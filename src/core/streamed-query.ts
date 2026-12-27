import type { QueryFunction, QueryFunctionContext } from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Predicate from "effect/Predicate";
import * as Stream from "effect/Stream";

import type { RuntimeOptions } from "./configure";
import { markFetched } from "./decoded-sharing";
import { linkRunner } from "./linked-abort";
import type {
  OperationErrors,
  StreamingOperation,
  StreamPreparation,
  StreamQueryOperation,
} from "./operation";
import { publishStream } from "./stream-publication";
import { maxTimerDelayMs } from "./timer";
import type { JsonValue, RunPromiseExit, StreamRefetchMode } from "./types";

type StreamQueryPolicy =
  | {
      readonly _tag: "Accumulated";
      readonly maxChunks: number;
      readonly refetchMode: StreamRefetchMode;
      readonly publicationBatchSize: number;
      readonly publicationMaxWaitMs: number | undefined;
    }
  | { readonly _tag: "Live"; readonly coalesceMs: number | undefined };

interface PreparedStreamPolicy {
  readonly policy: StreamQueryPolicy;
  readonly history: Readonly<Record<string, JsonValue>> | undefined;
}

export const isPositiveSafeInteger: Predicate.Refinement<unknown, number> = (
  value
): value is number =>
  Predicate.isNumber(value) && Number.isSafeInteger(value) && value > 0;

const deadlineOption = (
  options: RuntimeOptions,
  name: "coalesceMs" | "publicationMaxWaitMs"
): number | undefined => {
  const value = options[name];

  if (value === undefined) {
    return value;
  }

  if (!isPositiveSafeInteger(value) || value > maxTimerDelayMs) {
    throw new RangeError(
      `${name} must be an integer from 1 to ${maxTimerDelayMs}`
    );
  }

  return value;
};

const viewPolicyFields = {
  live: ["coalesceMs", "sseOptions"],
  streamed: [
    "maxChunks",
    "refetchMode",
    "publicationBatchSize",
    "publicationMaxWaitMs",
    "sseOptions",
  ],
};

const policyFields = [...viewPolicyFields.live, ...viewPolicyFields.streamed];

export const isStreamPolicyOption = (
  view: StreamQueryOperation,
  name: string
): boolean => viewPolicyFields[view].includes(name);

const omitStreamPolicy = <Options extends object>(
  options: Options
): Options => {
  const rest = { ...options };

  for (const key of policyFields) {
    Reflect.deleteProperty(rest, key);
  }

  return rest;
};

const prepareLivePolicy = (options: RuntimeOptions): PreparedStreamPolicy => {
  const coalesceMs = deadlineOption(options, "coalesceMs");

  return {
    policy: { _tag: "Live", coalesceMs },
    history: coalesceMs === undefined ? undefined : { coalesceMs },
  };
};

const prepareAccumulatedPolicy = (
  options: RuntimeOptions,
  invalid: OperationErrors["config"]
): PreparedStreamPolicy => {
  const {
    maxChunks,
    refetchMode = "reset",
    publicationBatchSize = 1,
  } = options;

  if (maxChunks !== "unbounded" && !isPositiveSafeInteger(maxChunks)) {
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

  if (!isPositiveSafeInteger(publicationBatchSize)) {
    throw new RangeError(
      "publicationBatchSize must be a positive safe integer"
    );
  }

  const publicationMaxWaitMs = deadlineOption(options, "publicationMaxWaitMs");

  return {
    policy: {
      _tag: "Accumulated",
      maxChunks: maxChunks === "unbounded" ? Infinity : maxChunks,
      refetchMode,
      publicationBatchSize,
      publicationMaxWaitMs,
    },
    history: {
      maxChunks: maxChunks === "unbounded" ? null : maxChunks,
      refetchMode,
      ...(publicationBatchSize === 1
        ? undefined
        : {
            publicationBatchSize,
            ...(publicationMaxWaitMs === undefined
              ? undefined
              : { publicationMaxWaitMs }),
          }),
    },
  };
};

interface MakeStreamQueryOptions<E, R> {
  readonly policy: StreamQueryPolicy;
  readonly operation: StreamQueryOperation;
  readonly source: Stream.Stream<unknown, E, R>;
  readonly errors: OperationErrors;
  readonly runPromiseExit: RunPromiseExit<R>;
}

type Write<Data> = (update: (previous: Data | undefined) => Data) => void;

const makeStreamQuery = <E, R>({
  policy,
  operation,
  source,
  errors,
  runPromiseExit,
}: MakeStreamQueryOptions<E, R>): QueryFunction => {
  const openQuery = ({ client, queryKey, signal }: QueryFunctionContext) => {
    signal.throwIfAborted();

    const { queryHash } = client.defaultQueryOptions({ queryKey });
    const query = client.getQueryCache().get(queryHash);

    if (
      query?.queryKey !== queryKey ||
      query.state.fetchStatus !== "fetching"
    ) {
      throw errors.config(
        "UnsupportedQueryHash",
        "Stream queries must run through QueryClient with consistent hashing"
      );
    }

    return query;
  };

  const run = async <Data>(
    { client, queryKey, signal }: QueryFunctionContext,
    publication: (write: Write<Data>) => Effect.Effect<void, E, R>
  ) => {
    const failedWrite = new AbortController();

    const write: Write<Data> = (update) => {
      if (signal.aborted || failedWrite.signal.aborted) {
        return;
      }

      try {
        client.setQueryData<Data>(queryKey, update);
      } catch (error) {
        failedWrite.abort(error);
      }
    };

    const exit = await linkRunner(runPromiseExit, failedWrite.signal)(
      publication(write),
      { signal }
    );

    failedWrite.signal.throwIfAborted();

    if (
      Exit.isFailure(exit) &&
      !(signal.aborted && Cause.hasInterruptsOnly(exit.cause))
    ) {
      throw errors.execution(operation, exit.cause);
    }
  };

  if (policy._tag === "Live") {
    const { coalesceMs } = policy;

    return async (context) => {
      const query = openQuery(context);
      let emitted = false;

      await run<unknown>(context, (write) =>
        publishStream(
          source,
          {
            size: coalesceMs === undefined ? 1 : "latest",
            maxWaitMs: coalesceMs,
          },
          ([value]) => {
            emitted = true;
            write(() => {
              if (query.state.fetchFailureCount > 0) {
                query.setState({
                  fetchFailureCount: 0,
                  fetchFailureReason: null,
                });
              }

              return value === undefined ? null : markFetched(context, value);
            });
          }
        )
      );

      if (!emitted && !context.signal.aborted) {
        throw errors.emptyStream();
      }

      return query.state.data;
    };
  }

  const { maxChunks, refetchMode, publicationBatchSize, publicationMaxWaitMs } =
    policy;

  return async (context) => {
    const query = openQuery(context);
    const isRefetch = query.isFetched();
    let restarting = isRefetch && refetchMode === "reset";

    if (restarting) {
      query.setState({
        data: undefined,
        dataUpdateCount: 0,
        dataUpdatedAt: 0,
        error: null,
        errorUpdateCount: 0,
        errorUpdatedAt: 0,
        fetchFailureCount: 0,
        fetchFailureReason: null,
        fetchMeta: null,
        fetchStatus: "fetching",
        isInvalidated: false,
        status: "pending",
      });
    }

    await run<readonly unknown[]>(context, (write) =>
      isRefetch && refetchMode === "replace"
        ? Stream.runCollect(Stream.takeRight(source, maxChunks)).pipe(
            Effect.flatMap((values) =>
              Effect.sync(() => {
                write(() => values);
              })
            )
          )
        : publishStream(
            source,
            { size: publicationBatchSize, maxWaitMs: publicationMaxWaitMs },
            (values) => {
              write((previous = []) => {
                const history = restarting ? [] : previous;
                restarting = false;

                return [...history, ...values].slice(-maxChunks);
              });
            }
          )
    );

    return restarting ? [] : (query.state.data ?? []);
  };
};

export const prepareStream = (
  { errors, stream }: StreamingOperation,
  options: RuntimeOptions,
  operation: StreamQueryOperation
): StreamPreparation => {
  const { policy, history } =
    operation === "live"
      ? prepareLivePolicy(options)
      : prepareAccumulatedPolicy(options, errors.config);

  const source = stream(options["sseOptions"]);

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
