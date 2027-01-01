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
import * as Result from "effect/Result";

import { isQueryCancellation } from "./linked-abort";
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
  query:
    | Pick<Query<unknown, unknown>, "getObserversCount" | "state">
    | undefined
): void => {
  if (
    query !== undefined &&
    (query.state.fetchStatus !== "idle" || query.getObserversCount() > 0)
  ) {
    throw new Error("Stream snapshots require an idle query without observers");
  }
};

const cancelled = () => new CancelledError({ revert: true });

export const fetchStreamSnapshot = async <
  TQueryFnData,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  queryClient: QueryClient,
  options: StreamSnapshotQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
  { mode, signal, timeoutMs = 10_000 }: StreamSnapshotOptions = {}
): Promise<TData> => {
  signal?.throwIfAborted();
  validateSnapshotControls(options, timeoutMs);

  if (!Predicate.isFunction(options.queryFn)) {
    throw new TypeError("Stream snapshots require a callable query function");
  }

  const cache = queryClient.getQueryCache();

  const { persister, queryHash, select } =
    queryClient.defaultQueryOptions(options);

  const existing = cache.get(queryHash);

  let selected:
    | {
        readonly from: TQueryFnData;
        readonly result: Result.Result<TData, unknown>;
      }
    | undefined;

  const selectOnce = select && {
    select: (data: TQueryFnData): TData => {
      if (selected === undefined || !Object.is(selected.from, data)) {
        selected = { from: data, result: Result.try(() => select(data)) };
      }

      return Result.getOrThrow(selected.result);
    },
  };

  const readCached = async () =>
    await queryClient.query({
      ...options,
      ...selectOnce,
      queryHash,
      staleTime: "static",
    });

  if (mode === "cached" && existing?.state.status === "success") {
    return await readCached();
  }

  assertIdle(existing);
  existing?.invalidate();

  const freshOptions = { ...options, queryHash, initialDataUpdatedAt: 0 };

  const query = cache.build<TQueryFnData, TError, TQueryFnData, TQueryKey>(
    queryClient,
    freshOptions
  );

  signal?.throwIfAborted();

  const current = cache.get<TQueryFnData, TError, TQueryFnData, TQueryKey>(
    queryHash
  );

  assertIdle(current);

  if (current !== query) {
    throw new Error("Stream snapshots require a query that stays cached");
  }

  const before = query.state;
  let updatesBefore = before.dataUpdateCount;
  let ownPromise: Promise<TQueryFnData> | undefined;
  let ownSignal: AbortSignal | undefined;
  let closed = false;
  let captured: Promise<TData> | undefined;
  let failure: { readonly error: unknown } | undefined;
  let cancellation: Promise<void> | undefined;
  const executions: Promise<TQueryFnData>[] = [];
  const abandoned = new AbortController();
  let decide!: () => void;
  let abandon!: (reason: AbortSignal["reason"]) => void;

  // oxlint-disable-next-line promise/avoid-new
  const decision = new Promise<void>((resolve, reject) => {
    decide = resolve;
    abandon = reject;
  });

  /**
   * The snapshot owns one fetch of one query, until that fetch ends or the application cancels,
   * replaces, or removes it. A later fetch belongs to the application.
   */
  const owns = () => ownPromise === undefined || query.promise === ownPromise;

  const capturePublication = () => {
    captured ??= readCached();
    captured.catch(Function.constVoid);
    decide();
  };

  /** An earlier cache listener can end the fetch before this one hears of its publication. */
  const onCancelled = () => {
    const { data, dataUpdateCount, isInvalidated } = query.state;

    const reverted =
      isInvalidated &&
      data === before.data &&
      dataUpdateCount === before.dataUpdateCount;

    if (dataUpdateCount > updatesBefore && !reverted) {
      capturePublication();
    }

    abandon(cancelled());
  };

  const watchPausedFetch = async () => {
    try {
      await ownPromise;
    } catch (error) {
      if (error instanceof CancelledError) {
        abandon(error);
      }
    }
  };

  const adopt = (candidate: AbortSignal): boolean => {
    if (ownSignal === undefined && owns()) {
      ownSignal = candidate;
      ownPromise = query.promise;
      candidate.addEventListener("abort", onCancelled, { once: true });
    }

    return ownSignal === candidate;
  };

  const execute = async (context: QueryFunctionContext<TQueryKey>) => {
    if (closed || context.signal.aborted) {
      throw cancelled();
    }

    try {
      return await options.queryFn(context);
    } catch (error) {
      if (context.signal.aborted && !isQueryCancellation(error)) {
        failure = { error };
      }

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
    (async (_run, context, persisted) => {
      if (!adopt(context.signal)) {
        return await persister(options.queryFn, context, persisted);
      }

      let accepting = true;

      const run: QueryFunction<TQueryFnData, TQueryKey> = async (own) => {
        if (!accepting) {
          throw cancelled();
        }

        return await track({
          ...own,
          signal: AbortSignal.any([
            context.signal,
            own.signal,
            abandoned.signal,
          ]),
        });
      };

      try {
        return await persister(run, context, persisted);
      } finally {
        accepting = false;
      }
    });

  /** Lets the query drop everything that this capture keeps in memory. */
  const restoreOptions = () => {
    if (query.options.queryFn === capture) {
      query.options = {
        ...query.options,
        queryFn: options.queryFn,
        ...(persister !== undefined && { persister }),
        ...(select !== undefined && { select }),
      };
    }
  };

  const stop = cache.subscribe((event) => {
    if (
      event.type !== "updated" ||
      event.query !== query ||
      query.state.fetchStatus === "idle" ||
      !owns()
    ) {
      return;
    }

    const { dataUpdateCount } = query.state;

    if (event.action.type === "setState") {
      updatesBefore = dataUpdateCount;
    } else if (
      event.action.type === "success" &&
      dataUpdateCount > updatesBefore
    ) {
      capturePublication();
      void cancel();
    }
  });

  const cancel = async () => {
    if (owns()) {
      cancellation = query.cancel({ revert: true });
    }

    await cancellation;
  };

  const onAbort = function onAbort(this: AbortSignal) {
    closed = true;
    abandon(this.reason);
  };

  signal?.addEventListener("abort", onAbort, { once: true });

  const timer = setTimeout(() => {
    closed = true;
    abandon(new DOMException("Stream snapshot timed out", "TimeoutError"));
  }, timeoutMs);

  let result: TData;

  try {
    const fetching = queryClient.query({
      ...freshOptions,
      ...selectOnce,
      staleTime: 0,
      queryFn: capture,
      ...(persist !== undefined && { persister: persist }),
    });

    ownPromise ??= query.promise;
    void watchPausedFetch();
    await Promise.race([decision, fetching]);
    result = await (captured ?? fetching);
  } finally {
    closed = true;
    decide();
    stop();
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    await cancel();
    restoreOptions();
    abandoned.abort();
    ownSignal?.removeEventListener("abort", onCancelled);
    await Promise.allSettled(executions);
  }

  if (failure !== undefined) {
    throw failure.error;
  }

  return result;
};
