import { QueryClient } from "@tanstack/query-core";
import type {
  QueryClientConfig,
  QueryFunction,
  QueryKey,
} from "@tanstack/query-core";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { expect, vi } from "vite-plus/test";

import { captureFailure } from "./async";

export const makeQueryClient = (config?: QueryClientConfig) =>
  Effect.acquireRelease(
    Effect.sync(() => new QueryClient(config)),
    (queryClient) =>
      Effect.sync(() => {
        queryClient.clear();
      })
  );

export const observeExecution = async (
  queryClient: QueryClient,
  options: {
    readonly queryKey: QueryKey;
    readonly queryFn: QueryFunction;
  }
) => {
  let execution: Promise<unknown> | undefined;

  void captureFailure(
    queryClient.query({
      queryKey: options.queryKey,
      retry: false,
      queryFn: async (context) => {
        const running = Promise.resolve(options.queryFn(context));
        execution = captureFailure(running);

        return await running;
      },
    })
  );

  return await execution;
};

export const waitForQueryState = Effect.fnUntraced(function* waitForQueryState(
  queryClient: QueryClient,
  check: () => boolean
) {
  const ready = yield* Deferred.make<boolean>();

  const observe = () => {
    if (check()) {
      Deferred.doneUnsafe(ready, Exit.succeed(true));
    }
  };

  yield* Effect.acquireRelease(
    Effect.sync(() => queryClient.getQueryCache().subscribe(observe)),
    (unsubscribe) => Effect.sync(unsubscribe)
  );
  observe();
  yield* Deferred.await(ready).pipe(Effect.timeout("5 seconds"));
}, Effect.scoped);

export const trackSnapshotSubscriptions = (queryClient: QueryClient) => {
  const cache = queryClient.getQueryCache();
  const originalSubscribe = cache.subscribe.bind(cache);
  const subscribe = vi.spyOn(cache, "subscribe");

  return {
    subscribe,
    capture: () => {
      const callback = vi.fn<Parameters<typeof originalSubscribe>[0]>();
      const unsubscribe = vi.fn<() => void>();
      subscribe.mockImplementationOnce((listener) => {
        callback.mockImplementation(listener);
        unsubscribe.mockImplementation(originalSubscribe(callback));

        return unsubscribe;
      });

      return {
        callback,
        unsubscribe,
        expectReleased: () => {
          expect(unsubscribe).toHaveBeenCalledOnce();
          callback.mockClear();
          queryClient.setQueryData(["snapshot-listener-probe"], true);
          expect(callback).not.toHaveBeenCalled();
        },
      };
    },
  };
};
