import { CancelledError } from "@tanstack/query-core";
import type {
  DefaultError,
  QueryClient,
  QueryExecuteOptions,
  QueryFunction,
  QueryKey,
} from "@tanstack/query-core";
import * as Predicate from "effect/Predicate";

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
    timeoutMs > 2_147_483_647
  ) {
    throw new RangeError("timeoutMs must be positive and at most 2147483647");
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
  const pending = new Set<Promise<void>>();
  let cancellation: Promise<void> | undefined;

  const cancel = async () => {
    cancellation ??= queryClient.cancelQueries({
      predicate: (query) => query.queryHash === queryHash,
    });
    await cancellation;
  };

  let ready!: () => void;
  let rejectPublication!: (reason: AbortSignal["reason"]) => void;

  // oxlint-disable-next-line promise/avoid-new
  const publication = new Promise<void>((resolve, reject) => {
    ready = resolve;
    rejectPublication = reject;
  });

  const stop = cache.subscribe((event) => {
    if (
      event.query.queryHash === queryHash &&
      event.type === "updated" &&
      event.action.type === "success"
    ) {
      captured = true;
      closed = true;

      if (event.action.manual === true) {
        ready();
        void cancel();
      }
    }
  });

  const onAbort = () => {
    rejectPublication(signal?.reason);
  };

  signal?.addEventListener("abort", onAbort, { once: true });

  const timer = setTimeout(() => {
    rejectPublication(
      new DOMException("Stream snapshot timed out", "TimeoutError")
    );
  }, timeoutMs);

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
      queryFn: async (context) => {
        if (closed || context.signal.aborted) {
          throw new CancelledError({ revert: true });
        }

        failed = false;
        failure = undefined;
        executionSignal = context.signal;
        let finished!: () => void;

        // oxlint-disable-next-line promise/avoid-new
        const cleanup = new Promise<void>((resolve) => {
          finished = resolve;
        });

        pending.add(cleanup);

        try {
          return await options.queryFn(context);
        } catch (error) {
          failed = true;
          failure = error;
          throw error;
        } finally {
          pending.delete(cleanup);
          finished();
        }
      },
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
    await Promise.all(pending);
  }

  if (failed) {
    throw failure;
  }

  return result;
};
