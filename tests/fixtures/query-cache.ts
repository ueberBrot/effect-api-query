import { hashKey, QueryClient } from "@tanstack/query-core";
import type {
  QueryClientConfig,
  QueryFunction,
  QueryKey,
} from "@tanstack/query-core";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { captureFailure } from "./async";

export const prefixedHash = (prefix: string) => (key: QueryKey) =>
  `${prefix}:${JSON.stringify(key)}`;

export const useQueryHash = (client: QueryClient, prefix: string) => {
  const defaults = client.getDefaultOptions();

  client.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, queryKeyHashFn: prefixedHash(prefix) },
  });
};

export const makeCollidingQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: { queryKeyHashFn: ([, adapter]) => hashKey([adapter]) },
    },
  });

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
