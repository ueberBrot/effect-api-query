import { CancelledError } from "@tanstack/query-core";
import type {
  DefaultError,
  Query,
  QueryClient,
  QueryExecuteOptions,
  QueryFunction,
  QueryFunctionContext,
  QueryKey,
} from "@tanstack/query-core";
import * as Function from "effect/Function";
import * as Predicate from "effect/Predicate";

import { maxTimerDelayMs } from "./timer";

export interface StreamSnapshotOptions {
  readonly mode?: "fresh" | "cached";
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

const validateSnapshotControls = (
  options: Pick<QueryExecuteOptions, "queryHash" | "queryKeyHashFn">,
  timeoutMs: number
): void => {
  if (
    Object.hasOwn(options, "queryHash") ||
    Object.hasOwn(options, "queryKeyHashFn")
  ) {
    throw new TypeError(
      "Stream snapshots inherit hashing from QueryClient defaults"
    );
  }

  if (
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > maxTimerDelayMs
  ) {
    throw new RangeError(
      `timeoutMs must be positive and at most ${maxTimerDelayMs}`
    );
  }
};

export type StreamSnapshotQueryOptions<
  A,
  E,
  Data,
  K extends QueryKey,
> = QueryExecuteOptions<A, E, Data, A, K> & {
  readonly queryFn: QueryFunction<A, K>;
  readonly queryHash?: never;
  readonly queryKeyHashFn?: never;
};

const assertIdle = (
  query: Pick<Query, "getObserversCount" | "state"> | undefined
): void => {
  if (
    query !== undefined &&
    (query.state.fetchStatus !== "idle" || query.getObserversCount() > 0)
  ) {
    throw new Error("Stream snapshots require an idle query without observers");
  }
};

export const fetchStreamSnapshot = async <
  TQueryFnData,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  queryClient: QueryClient,
  options: StreamSnapshotQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
  { mode = "fresh", signal, timeoutMs = 10_000 }: StreamSnapshotOptions = {}
): Promise<TData> => {
  signal?.throwIfAborted();
  validateSnapshotControls(options, timeoutMs);

  if (!Predicate.isFunction(options.queryFn)) {
    throw new TypeError("Stream snapshots require a callable query function");
  }

  const cache = queryClient.getQueryCache();
  const { persister, queryHash } = queryClient.defaultQueryOptions(options);
  const existing = cache.get(queryHash);

  const readCached = async () =>
    await queryClient.query({ ...options, queryHash, staleTime: "static" });

  if (mode === "cached" && existing?.state.status === "success") {
    return await readCached();
  }

  assertIdle(existing);
  existing?.invalidate();
  signal?.throwIfAborted();
  assertIdle(cache.get(queryHash));

  let query: Query<TQueryFnData, TError, TQueryFnData, TQueryKey> | undefined;
  let ownPromise: Promise<TQueryFnData> | undefined;
  let ownSignal: AbortSignal | undefined;
  let updatesBefore = 0;
  let closed = false;
  let released = false;
  let captured: Promise<TData> | undefined;
  let failure: { readonly error: unknown } | undefined;
  let cancellation: Promise<void> | undefined;
  const executions: Promise<TQueryFnData>[] = [];
  let decide!: () => void;
  let abandon!: (reason: AbortSignal["reason"]) => void;

  // oxlint-disable-next-line promise/avoid-new
  const decision = new Promise<void>((resolve, reject) => {
    decide = resolve;
    abandon = reject;
  });

  decision.catch(Function.constVoid);

  /**
   * The snapshot owns one fetch of one query, until that fetch ends or the application cancels,
   * replaces, or removes it. A later fetch belongs to the application.
   */
  const owns = () =>
    !released && (ownPromise === undefined || query?.promise === ownPromise);

  const release = () => {
    closed = true;
    released = true;

    if (query?.options.queryFn === capture) {
      query.options = {
        ...query.options,
        queryFn: options.queryFn,
        ...(persister !== undefined && { persister }),
      };
    }
  };

  const capturePublication = () => {
    captured ??= readCached();
    captured.catch(Function.constVoid);
    decide();
  };

  /** An earlier cache listener can replace the fetch before this one hears of its publication. */
  const onCancelled = () => {
    if (!released && (query?.state.dataUpdateCount ?? 0) > updatesBefore) {
      capturePublication();
    }

    release();
    abandon(new CancelledError({ revert: true }));
  };

  const watchCancellation = async (fetch: typeof ownPromise) => {
    try {
      await fetch;
    } catch (error) {
      if (error instanceof CancelledError) {
        onCancelled();
      }
    }
  };

  const adopt = (candidate: AbortSignal): boolean => {
    if (ownSignal === undefined && owns()) {
      ownSignal = candidate;
      candidate.addEventListener("abort", onCancelled, { once: true });
    }

    return ownSignal === candidate;
  };

  const execute = async (context: QueryFunctionContext<TQueryKey>) => {
    if (closed || context.signal.aborted) {
      throw new CancelledError({ revert: true });
    }

    failure = undefined;

    try {
      return await options.queryFn(context);
    } catch (error) {
      failure = { error };
      throw error;
    }
  };

  const track: QueryFunction<TQueryFnData, TQueryKey> = async (context) => {
    const execution = execute(context);
    executions.push(execution);

    return await execution;
  };

  const capture: QueryFunction<TQueryFnData, TQueryKey> = async (context) =>
    await (adopt(context.signal) ? track(context) : options.queryFn(context));

  const persist: typeof persister =
    persister &&
    (async (_run, context, persisted) =>
      await persister(
        adopt(context.signal) ? track : options.queryFn,
        context,
        persisted
      ));

  const stop = cache.subscribe((event) => {
    if (event.type !== "updated" || event.query.queryHash !== queryHash) {
      return;
    }

    if (query === undefined) {
      if (event.action.type === "fetch") {
        query = cache.get<TQueryFnData, TError, TQueryFnData, TQueryKey>(
          queryHash
        );
        updatesBefore = event.query.state.dataUpdateCount;
      }

      return;
    }

    if (event.query !== query || !owns()) {
      return;
    }

    const { type } = event.action;

    if (type === "success" && query.state.fetchStatus !== "idle") {
      capturePublication();
      void cancel();
    } else if (type === "success" || type === "error" || type === "fetch") {
      release();
    }
  });

  const cancel = async () => {
    if (owns()) {
      cancellation = query?.cancel({ revert: true });
    }

    await cancellation;
  };

  const onAbort = () => {
    closed = true;
    abandon(signal?.reason);
  };

  signal?.addEventListener("abort", onAbort, { once: true });

  const timer = setTimeout(() => {
    closed = true;
    abandon(new DOMException("Stream snapshot timed out", "TimeoutError"));
  }, timeoutMs);

  let result: TData;

  try {
    const fetching = queryClient.query({
      ...options,
      queryHash,
      staleTime: 0,
      initialDataUpdatedAt: 0,
      queryFn: capture,
      ...(persist !== undefined && { persister: persist }),
    });

    ownPromise = query?.promise;
    void watchCancellation(ownPromise);
    await Promise.race([decision, fetching]);
    result = await (captured ?? fetching);
  } finally {
    closed = true;
    stop();
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    await cancel();
    release();
    ownSignal?.removeEventListener("abort", onCancelled);
    await Promise.allSettled(executions);
  }

  if (failure !== undefined) {
    throw failure.error;
  }

  return result;
};
