import {
  hashKey,
  noop,
  QueryClient,
  QueryObserver,
} from "@tanstack/query-core";
import type {
  QueryClientConfig,
  QueryFunction,
  QueryKey,
} from "@tanstack/query-core";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Latch from "effect/Latch";

import { captureFailure, gate } from "./async";

export const prefixedHash = (prefix: string) => (key: QueryKey) =>
  `${prefix}:${JSON.stringify(key)}`;

export const hashOverrides = [
  { name: "hash", field: "queryHash", value: "override" },
  {
    name: "hash-function",
    field: "queryKeyHashFn",
    value: prefixedHash("override"),
  },
  { name: "undefined-hash", field: "queryHash", value: undefined },
  { name: "undefined-function", field: "queryKeyHashFn", value: undefined },
] as const;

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

export const makeHydrationClients = Effect.fnUntraced(
  function* makeHydrationClients(config?: QueryClientConfig) {
    return {
      server: yield* makeQueryClient(config),
      browser: yield* makeQueryClient(config),
    };
  }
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

export const startSharedFetch = (client: QueryClient, queryKey: QueryKey) => {
  const finish = gate();
  let signal: AbortSignal | undefined;

  const running = captureFailure(
    client.query({
      queryKey,
      queryFn: async (ctx) => {
        ({ signal } = ctx);
        await finish.promise;

        return 5;
      },
    })
  );

  return {
    running,
    complete: finish.open,
    cancelled: () => signal?.aborted === true,
  };
};

export const observeIdleEntry = (client: QueryClient, queryKey: QueryKey) =>
  new QueryObserver(client, { queryKey, enabled: false }).subscribe(noop);

export const observeActiveEntry = Effect.fnUntraced(
  function* observeActiveEntry(client: QueryClient, queryKey: QueryKey) {
    const observer = new QueryObserver(client, {
      queryKey,
      staleTime: Infinity,
    });

    yield* Effect.acquireRelease(
      Effect.sync(() => observer.subscribe(noop)),
      (stop) => Effect.sync(stop)
    );

    return observer;
  }
);

export const holdRefetch = (
  client: QueryClient,
  queryKey: QueryKey,
  hooks?: { readonly start: () => void; readonly finish: () => void }
) => {
  const started = Latch.makeUnsafe();
  let active: AbortSignal | undefined;
  let starts = 0;
  const release = Deferred.makeUnsafe<number, Error>();

  client.setQueryDefaults(queryKey, {
    retry: false,
    queryFn: async ({ signal }) => {
      active = signal;
      starts += 1;
      hooks?.start();
      started.openUnsafe();

      try {
        return await Effect.runPromise(Deferred.await(release), { signal });
      } finally {
        hooks?.finish();
      }
    },
  });
  client.setQueryData(queryKey, 1);

  return {
    queryKey,
    started: started.await,
    calls: () => starts,
    cancelled: () => active?.aborted === true,
    finish: Deferred.succeed(release, 2).pipe(Effect.asVoid),
    fail: (error: Error) => Deferred.fail(release, error).pipe(Effect.asVoid),
  };
};
