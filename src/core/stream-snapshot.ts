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

const replaceQueryFn = <A, E, K extends QueryKey>(
  query: Query<A, E, A, K> | undefined,
  current: QueryFunction<A, K>,
  replacement: QueryFunction<A, K>
): void => {
  if (query?.options.queryFn === current) {
    query.options = { ...query.options, queryFn: replacement };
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
  const { queryHash } = queryClient.defaultQueryOptions(options);
  const existing = cache.get(queryHash);

  if (mode === "cached" && existing?.state.status === "success") {
    return await queryClient.query({
      ...options,
      queryHash,
      staleTime: "static",
    });
  }

  if (
    existing !== undefined &&
    (existing.state.fetchStatus !== "idle" || existing.getObserversCount() > 0)
  ) {
    throw new Error("Stream snapshots require an idle query without observers");
  }

  let captured = false;
  let closed = false;
  let executionSignal: AbortSignal | undefined;
  let failed = false;
  let failure: unknown;
  const executions: Promise<TQueryFnData>[] = [];
  let cancellation: Promise<void> | undefined;

  const execute = async (context: QueryFunctionContext<TQueryKey>) => {
    if (closed || context.signal.aborted) {
      throw new CancelledError({ revert: true });
    }

    failed = false;
    failure = undefined;
    executionSignal = context.signal;

    try {
      return await options.queryFn(context);
    } catch (error) {
      if (executionSignal === context.signal) {
        failed = true;
        failure = error;
      }

      throw error;
    }
  };

  let ready!: () => void;
  let rejectPublication!: (reason: AbortSignal["reason"]) => void;

  // oxlint-disable-next-line promise/avoid-new
  const publication = new Promise<void>((resolve, reject) => {
    ready = resolve;
    rejectPublication = reject;
  });

  publication.catch(Function.constVoid);

  const stop = cache.subscribe((event) => {
    if (event.query.queryHash !== queryHash || event.type !== "updated") {
      return;
    }

    if (event.action.type === "error") {
      restoreQueryFn();
      cancellation ??= Promise.resolve();
    }

    if (event.action.type === "success") {
      captured = true;
      closed = true;
      restoreQueryFn();

      if (event.action.manual === true) {
        ready();
        void cancel();
      } else {
        cancellation ??= Promise.resolve();
      }
    }
  });

  const onAbort = () => {
    closed = true;
    rejectPublication(signal?.reason);
  };

  signal?.addEventListener("abort", onAbort, { once: true });

  const timer = setTimeout(() => {
    closed = true;
    rejectPublication(
      new DOMException("Stream snapshot timed out", "TimeoutError")
    );
  }, timeoutMs);

  const capture: typeof options.queryFn = async (context) => {
    const startsAfterCapture =
      executionSignal !== undefined &&
      executionSignal !== context.signal &&
      !executionSignal.aborted;

    if (startsAfterCapture) {
      return await options.queryFn(context);
    }

    const execution = execute(context);
    executions.push(execution);

    return await execution;
  };

  const restoreQueryFn = () => {
    replaceQueryFn(
      cache.get<TQueryFnData, TError, TQueryFnData, TQueryKey>(queryHash),
      capture,
      options.queryFn
    );
  };

  const cancel = async () => {
    restoreQueryFn();

    cancellation ??= queryClient.cancelQueries({
      predicate: (query) => query.queryHash === queryHash,
    });
    await cancellation;
  };

  let result: TData;

  try {
    void queryClient.invalidateQueries({
      predicate: (query) => query.queryHash === queryHash,
      refetchType: "none",
    });
    signal?.throwIfAborted();

    const fetching = queryClient.query({
      ...options,
      queryHash,
      staleTime: 0,
      initialDataUpdatedAt: 0,
      queryFn: capture,
    });

    await Promise.race([publication, fetching]);
    result = await fetching;

    if (
      !captured &&
      (executionSignal === undefined || executionSignal.aborted)
    ) {
      throw new CancelledError({ revert: true });
    }
  } finally {
    closed = true;
    stop();
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    await cancel();
    await Promise.allSettled(executions);
  }

  if (failed) {
    throw failure;
  }

  return result;
};
