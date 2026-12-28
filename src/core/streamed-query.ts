import { replaceEqualDeep } from "@tanstack/query-core";
import type {
  Query,
  QueryFunction,
  QueryFunctionContext,
} from "@tanstack/query-core";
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

interface Publisher<Data> {
  readonly write: (update: (previous: Data | undefined) => Data) => void;
  /** Writes an update that only appends to the history, or drops its start. */
  readonly append: Publisher<Data>["write"];
  readonly stopped: () => boolean;
}

/** Unlike `fetchStatus`, this cannot be overwritten by other code, such as a cache broadcast. */
const isRunning = ({ promise }: Query) => promise !== undefined;

/** An observer that hears about this can cancel or reset the query, so check the signal after it. */
const clearFailures = <Data>(query: Query<Data>) => {
  if (query.state.fetchFailureCount > 0) {
    query.setState({ fetchFailureCount: 0, fetchFailureReason: null });
  }
};

/** Finds the entry that `setQueryData` writes to. */
const findQuery = <Data>({ client, queryKey }: QueryFunctionContext) =>
  client
    .getQueryCache()
    .get<Data>(client.defaultQueryOptions({ queryKey }).queryHash);

/**
 * Keeps the elements of a history that grew or moved. By default, Query Core compares each array in
 * full and merges the neighbors in a moving window, so the cost would grow with the history. It
 * still compares a history that starts with a new value, because that one holds only new values.
 */
const shareHistory = (
  previous: readonly unknown[],
  incoming: readonly unknown[]
): readonly unknown[] => {
  if (!previous.includes(incoming[0])) {
    return replaceEqualDeep(previous, incoming);
  }

  const isUnchanged =
    previous.length === incoming.length &&
    incoming.every(
      (chunk, index) =>
        replaceEqualDeep(previous[index], chunk) === previous[index]
    );

  return isUnchanged ? previous : incoming;
};

/** Query Core reads the option before it notifies anyone, so nobody else sees the replacement. */
const publishHistory = <Data>(query: Query<Data>, publish: () => void) => {
  const { options } = query;
  const { structuralSharing } = options;

  if (structuralSharing === false || Predicate.isFunction(structuralSharing)) {
    publish();

    return;
  }

  const restore = () => {
    if (query.options === replaced) {
      query.options = options;
    }
  };

  const replaced: typeof options = {
    ...options,
    structuralSharing: (previous, incoming) => {
      restore();

      return Array.isArray(previous) && Array.isArray(incoming)
        ? shareHistory(previous, incoming)
        : incoming;
    },
  };

  query.options = replaced;

  try {
    publish();
  } finally {
    restore();
  }
};

const makeStreamQuery = <E, R>({
  policy,
  operation,
  source,
  errors,
  runPromiseExit,
}: MakeStreamQueryOptions<E, R>): QueryFunction => {
  const unsupportedHash = () =>
    errors.config(
      "UnsupportedQueryHash",
      "Stream queries must run through QueryClient with consistent hashing"
    );

  const openQuery = <Data>(context: QueryFunctionContext) => {
    const { client, queryKey } = context;
    const query = findQuery<Data>(context);

    const [running, ...others] = client
      .getQueryCache()
      .getAll()
      .filter((entry) => entry.queryKey === queryKey && isRunning(entry));

    if (query === undefined || running !== query || others.length > 0) {
      throw unsupportedHash();
    }

    return query;
  };

  const run = async <Data>(
    context: QueryFunctionContext,
    query: Query<Data>,
    publication: (publisher: Publisher<Data>) => Effect.Effect<void, E, R>
  ) => {
    const { client, queryKey, signal } = context;
    const failedWrite = new AbortController();
    let writeError: unknown;
    const stopped = () => signal.aborted || failedWrite.signal.aborted;

    const writeThrough =
      (commit: (publish: () => void) => void): Publisher<Data>["write"] =>
      (update) => {
        if (stopped()) {
          return;
        }

        try {
          clearFailures(query);

          if (signal.aborted) {
            return;
          }

          if (findQuery(context) !== query) {
            throw unsupportedHash();
          }

          commit(() => {
            client.setQueryData<Data>(queryKey, () => update(query.state.data));
          });
        } catch (error) {
          writeError = error;
          failedWrite.abort();
        }
      };

    const write = writeThrough((publish) => {
      publish();
    });

    const append = writeThrough((publish) => {
      publishHistory(query, publish);
    });

    const exit = await linkRunner(runPromiseExit, failedWrite.signal)(
      signal.aborted
        ? Effect.interrupt
        : publication({ write, append, stopped }),
      { signal }
    );

    const failed =
      Exit.isFailure(exit) &&
      !(stopped() && Cause.hasInterruptsOnly(exit.cause));

    if (failed) {
      throw errors.execution(
        operation,
        failedWrite.signal.aborted
          ? Cause.combine(Cause.die(writeError), exit.cause)
          : exit.cause
      );
    }

    if (failedWrite.signal.aborted) {
      throw writeError;
    }
  };

  if (policy._tag === "Live") {
    const { coalesceMs } = policy;

    return async (context) => {
      const query = openQuery<unknown>(context);
      let emitted = false;

      await run(context, query, ({ write, stopped }) =>
        publishStream(
          source,
          {
            size: coalesceMs === undefined ? 1 : "latest",
            maxWaitMs: coalesceMs,
            stopped,
          },
          ([value]) => {
            emitted = true;
            write(() =>
              value === undefined ? null : markFetched(context, value)
            );
          }
        )
      );

      if (!emitted && !context.signal.aborted) {
        throw errors.emptyStream();
      }

      return query.state.data ?? null;
    };
  }

  const { maxChunks, refetchMode, publicationBatchSize, publicationMaxWaitMs } =
    policy;

  return async (context) => {
    const query = openQuery<readonly unknown[]>(context);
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
        fetchMeta: null,
        fetchStatus: "fetching",
        isInvalidated: false,
        status: "pending",
      });
    }

    await run(context, query, ({ write, append, stopped }) =>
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
            {
              size: publicationBatchSize,
              maxWaitMs: publicationMaxWaitMs,
              stopped,
            },
            (values) => {
              append((previous = []) => {
                const history = restarting ? [] : previous;
                restarting = false;

                const chunks = [...history, ...values];

                return chunks.length > maxChunks
                  ? chunks.slice(-maxChunks)
                  : chunks;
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
