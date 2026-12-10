import type {
  InitialDataFunction,
  QueryFunctionContext,
  QueryOptions,
  QueryState,
} from "@tanstack/query-core";
import {
  Cause,
  Effect,
  Exit,
  Predicate,
  Pull,
  Result,
  Scope,
  Stream,
} from "effect";

import type { RuntimeOptions } from "./configure";
import type {
  OperationErrors,
  StreamingOperation,
  StreamPreparation,
  StreamQueryOperation,
} from "./operation";
import { validateStreamHash } from "./stream-hash-index";
import {
  streamLiveSnapshots,
  streamPublicationBatches,
} from "./stream-publication";
import { closeScopeOnPullEnd } from "./stream-pull";
import type { JsonValue, RunPromiseExit, StreamRefetchMode } from "./types";

type StreamQueryPolicy =
  | {
      readonly maxChunks: number | undefined;
      readonly _tag: "Accumulated";
      readonly refetchMode: StreamRefetchMode;
      readonly publicationBatchSize: number;
      readonly publicationMaxWaitMs: number | undefined;
    }
  | { readonly _tag: "Live"; readonly coalesceMs: number | undefined };

// oxlint-disable-next-line anti-slop/no-unknown-parameters
const validatePublicationDeadline: (
  value: unknown,
  option?: string
) => asserts value is number | undefined = (
  publicationMaxWaitMs,
  option = "publicationMaxWaitMs"
) => {
  if (
    publicationMaxWaitMs !== undefined &&
    (!Predicate.isNumber(publicationMaxWaitMs) ||
      !Number.isSafeInteger(publicationMaxWaitMs) ||
      publicationMaxWaitMs <= 0 ||
      publicationMaxWaitMs > 2_147_483_647)
  ) {
    throw new RangeError(`${option} must be an integer from 1 to 2147483647`);
  }
};

const policyFields = [
  "coalesceMs",
  "maxChunks",
  "refetchMode",
  "publicationBatchSize",
  "publicationMaxWaitMs",
  "sseOptions",
];

export const isStreamPolicyOption = (
  view: "live" | "streamed",
  name: string
): boolean =>
  name === "sseOptions" ||
  (policyFields.includes(name) &&
    (name === "coalesceMs") === (view === "live"));

const omitStreamPolicy = <Options extends object>(
  options: Options
): Options => {
  const rest = { ...options };
  for (const key of policyFields) {
    Reflect.deleteProperty(rest, key);
  }
  return rest;
};

const accumulatedHistory = ({
  maxChunks,
  refetchMode,
  publicationBatchSize,
  publicationMaxWaitMs,
}: Extract<StreamQueryPolicy, { readonly _tag: "Accumulated" }>) => ({
  maxChunks: maxChunks ?? null,
  refetchMode,
  ...(publicationBatchSize === 1
    ? undefined
    : {
        publicationBatchSize,
        ...(publicationMaxWaitMs === undefined
          ? undefined
          : { publicationMaxWaitMs }),
      }),
});

const prepareStreamPolicy = (
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type
  options: Record<string, unknown>,
  operation: StreamQueryOperation,
  invalid: OperationErrors["config"]
) => {
  let policy: StreamQueryPolicy;
  if (operation === "streamed") {
    const {
      maxChunks,
      refetchMode = "reset",
      publicationBatchSize = 1,
      publicationMaxWaitMs,
    } = options;
    if (
      maxChunks !== "unbounded" &&
      (!Predicate.isNumber(maxChunks) ||
        !Number.isSafeInteger(maxChunks) ||
        maxChunks <= 0)
    ) {
      throw invalid(
        "InvalidMaxChunks",
        "maxChunks must be a positive safe integer or 'unbounded'"
      );
    }
    if (
      refetchMode !== "reset" &&
      refetchMode !== "append" &&
      refetchMode !== "replace"
    ) {
      throw invalid(
        "InvalidRefetchMode",
        "refetchMode must be reset, append, or replace"
      );
    }
    if (
      !Predicate.isNumber(publicationBatchSize) ||
      !Number.isSafeInteger(publicationBatchSize) ||
      publicationBatchSize <= 0
    ) {
      throw new RangeError(
        "publicationBatchSize must be a positive safe integer"
      );
    }
    validatePublicationDeadline(publicationMaxWaitMs);
    policy = {
      _tag: "Accumulated",
      maxChunks: maxChunks === "unbounded" ? undefined : maxChunks,
      refetchMode,
      publicationBatchSize,
      publicationMaxWaitMs,
    };
  } else {
    validatePublicationDeadline(options["coalesceMs"], "coalesceMs");
    policy = { _tag: "Live", coalesceMs: options["coalesceMs"] };
  }
  if (policy._tag === "Live") {
    return {
      policy,
      history:
        policy.coalesceMs === undefined
          ? undefined
          : { coalesceMs: policy.coalesceMs },
    };
  }
  return { policy, history: accumulatedHistory(policy) };
};

interface MakeStreamQueryOptions {
  readonly policy: StreamQueryPolicy;
  readonly operation: StreamQueryOperation;
  readonly source: Stream.Stream<unknown, unknown, unknown>;
  readonly errors: OperationErrors;
  readonly runPromiseExit: RunPromiseExit<unknown>;
}

const consumeQueryStream = async <A, Data>(
  context: QueryFunctionContext,
  stream: AsyncIterable<A>,
  initialValue: Data,
  reducer: (previous: Data, value: A) => Data
): Promise<Data> => {
  const { client, queryKey, signal } = context;
  for await (const value of stream) {
    if (signal.aborted) {
      break;
    }
    client.setQueryData<Data>(queryKey, (previous) =>
      // oxlint-disable-next-line typescript/prefer-nullish-coalescing
      reducer(previous === undefined ? initialValue : previous, value)
    );
  }
  const data = client.getQueryData<Data>(queryKey);
  // oxlint-disable-next-line typescript/prefer-nullish-coalescing
  return data === undefined ? initialValue : data;
};

const consumeReplacement = async <A>(
  { client, queryKey, signal }: QueryFunctionContext,
  batches: AsyncIterable<readonly A[]>,
  maxChunks: number | undefined
): Promise<A[]> => {
  const history: A[] = [];
  let start = 0;
  for await (const batch of batches) {
    if (signal.aborted) {
      break;
    }
    for (const value of batch) {
      if (maxChunks === undefined || history.length < maxChunks) {
        history.push(value);
      } else {
        history[start] = value;
        start = (start + 1) % maxChunks;
      }
    }
  }
  if (!signal.aborted) {
    client.setQueryData<A[]>(
      queryKey,
      start === 0
        ? history
        : [...history.slice(start), ...history.slice(0, start)]
    );
  }
  return client.getQueryData<A[]>(queryKey) ?? [];
};

const streamQueryIterable = <A>(
  source: AsyncIterable<A>,
  signal: AbortSignal,
  onEmpty?: () => Error
): AsyncIterable<A> => ({
  [Symbol.asyncIterator]() {
    const iterator = source[Symbol.asyncIterator]();
    let closePromise: Promise<IteratorResult<A>> | undefined;
    let emitted = false;
    const detach = () => {
      // oxlint-disable-next-line eslint/no-use-before-define
      signal.removeEventListener("abort", onAbort);
    };
    const close = async () => {
      closePromise ??= (async () => {
        try {
          return (
            (await iterator.return?.()) ?? { done: true, value: undefined }
          );
        } finally {
          detach();
        }
      })();
      return await closePromise;
    };
    const onAbort = () => {
      // oxlint-disable-next-line promise/prefer-await-to-then
      void Promise.resolve().then(close).catch(detach);
    };
    signal.addEventListener("abort", onAbort, { once: true });

    return {
      async next() {
        let result: IteratorResult<A>;
        if (signal.aborted) {
          result = await close();
        } else {
          try {
            result = await iterator.next();
          } catch (error) {
            detach();
            throw error;
          }
        }
        if (result.done === true) {
          detach();
          if (!emitted && !signal.aborted && onEmpty !== undefined) {
            throw onEmpty();
          }
        } else {
          emitted = true;
        }
        return result;
      },
      return: close,
      async throw(cause?: unknown) {
        detach();
        if (iterator.throw !== undefined) {
          return await iterator.throw(cause);
        }
        await close();
        throw cause;
      },
    };
  },
});

const restartedFetchState = {
  dataUpdateCount: 0,
  error: null,
  errorUpdateCount: 0,
  errorUpdatedAt: 0,
  fetchFailureCount: 0,
  fetchFailureReason: null,
  fetchMeta: null,
  fetchStatus: "fetching",
  isInvalidated: false,
} satisfies Partial<QueryState>;

const isInitialDataFunction = <TData>(
  initialData: TData | InitialDataFunction<TData>
): initialData is InitialDataFunction<TData> =>
  Predicate.isFunction(initialData);

const initialLiveState = <TData>({
  initialData,
  initialDataUpdatedAt,
}: QueryOptions<TData, Error, TData>): Partial<QueryState<TData>> => {
  const data = isInitialDataFunction(initialData) ? initialData() : initialData;
  if (data === undefined) {
    return { data, dataUpdatedAt: 0, status: "pending" };
  }
  const updatedAt = Predicate.isFunction(initialDataUpdatedAt)
    ? initialDataUpdatedAt()
    : initialDataUpdatedAt;
  return { data, dataUpdatedAt: updatedAt ?? Date.now(), status: "success" };
};

const makeStreamQuery = ({
  policy,
  operation,
  source,
  errors,
  runPromiseExit,
}: MakeStreamQueryOptions) => {
  const executionError = (cause: Cause.Cause<unknown>) =>
    errors.execution(operation, cause);
  const validateHash = (context: QueryFunctionContext) =>
    validateStreamHash(context, () =>
      errors.config(
        "UnsupportedQueryHash",
        "Stream queries require consistent QueryClient hashing"
      )
    );
  const guardedStream = (signal: AbortSignal) =>
    Stream.unwrap(
      Effect.gen(function* consumeStream() {
        const scope = yield* Scope.make();
        yield* Effect.addFinalizer((exit) =>
          Scope.close(scope, exit).pipe(
            Effect.catchCause((cause) => Effect.die(executionError(cause)))
          )
        );
        // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
        const pull = yield* Stream.toPull(source).pipe(Scope.provide(scope));
        return Stream.fromPull(
          Effect.succeed(
            Effect.uninterruptibleMask((restore) =>
              // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
              closeScopeOnPullEnd(scope, restore(pull)).pipe(
                Effect.catchCause((cause) => {
                  const completion = Pull.filterDone(cause);
                  if (
                    Result.isFailure(completion) &&
                    (!signal.aborted ||
                      !Cause.hasInterruptsOnly(completion.failure))
                  ) {
                    return Effect.fail(executionError(completion.failure));
                  }
                  // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
                  return Effect.failCause(cause);
                })
              )
            )
          )
        );
      })
    );
  const openStream = async <A>(
    stream: Stream.Stream<A, unknown, unknown>,
    signal: AbortSignal,
    onEmpty?: () => Error
  ) => {
    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
    const exit = await runPromiseExit(Stream.toAsyncIterableEffect(stream), {
      signal,
    });
    if (Exit.isFailure(exit)) {
      throw executionError(exit.cause);
    }
    return streamQueryIterable(exit.value, signal, onEmpty);
  };

  if (policy._tag === "Live") {
    return async (context: QueryFunctionContext) => {
      const query = validateHash(context);
      if (query?.isFetched() === true) {
        query.setState({
          ...restartedFetchState,
          ...initialLiveState(query.options),
        });
      }
      return await consumeQueryStream(
        context,
        await openStream(
          streamLiveSnapshots(guardedStream(context.signal), policy.coalesceMs),
          context.signal,
          errors.emptyStream
        ),
        null,
        // oxlint-disable-next-line anti-slop/no-unknown-parameters
        (_latest: unknown, value: unknown) =>
          value === undefined ? null : value
      );
    };
  }

  const { maxChunks, refetchMode, publicationBatchSize, publicationMaxWaitMs } =
    policy;
  return async (context: QueryFunctionContext) => {
    const query = validateHash(context);
    const isRefetch = query?.isFetched() === true;
    const reset = refetchMode === "reset" && isRefetch;
    if (reset) {
      query.setState({
        ...restartedFetchState,
        data: undefined,
        dataUpdatedAt: 0,
        status: "pending",
      });
    }
    const batches = await openStream(
      streamPublicationBatches(
        guardedStream(context.signal),
        publicationBatchSize,
        publicationMaxWaitMs
      ),
      context.signal
    );
    if (isRefetch && refetchMode === "replace") {
      return await consumeReplacement(context, batches, maxChunks);
    }
    let emitted = false;
    const initialValue: unknown[] = [];
    const result = await consumeQueryStream(
      context,
      batches,
      initialValue,
      (values: unknown[], batch: readonly unknown[]) => {
        const history = reset && !emitted ? [] : values;
        emitted = true;
        if (maxChunks === undefined) {
          return [...history, ...batch];
        }
        const start = Math.max(0, history.length + batch.length - maxChunks);
        // oxlint-disable-next-line unicorn/no-new-array
        const next = new Array<unknown>(history.length + batch.length - start);
        for (
          let index = start;
          index < history.length + batch.length;
          index += 1
        ) {
          next[index - start] =
            index < history.length
              ? history[index]
              : batch[index - history.length];
        }
        return next;
      }
    );
    return reset && !emitted ? [] : result;
  };
};

export const prepareStream = (
  { errors, stream }: StreamingOperation,
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type
  options: Record<string, unknown>,
  operation: StreamQueryOperation
): StreamPreparation => {
  const { sseOptions } = options;
  const { policy, history } = prepareStreamPolicy(
    options,
    operation,
    errors.config
  );
  const source = stream(sseOptions);
  return {
    identity:
      history === undefined && source.identity === undefined
        ? []
        : [Object.freeze({ ...history, ...source.identity })],
    options: omitStreamPolicy(options),
    makeQuery: (input, runPromiseExit, requestOptions) =>
      makeStreamQuery({
        policy,
        operation,
        source: source.open(input, requestOptions),
        errors,
        runPromiseExit,
      }),
  };
};

export const prepareStreamFilter = <Options extends object>(
  description: StreamingOperation,
  options: Options,
  defaults: RuntimeOptions | undefined,
  operation: StreamQueryOperation
): {
  readonly identity: readonly JsonValue[] | undefined;
  readonly options: Options;
} =>
  policyFields.some((key) => Object.hasOwn(options, key))
    ? {
        identity: prepareStream(
          description,
          { ...defaults, ...options },
          operation
        ).identity,
        options: omitStreamPolicy(options),
      }
    : { identity: undefined, options };
