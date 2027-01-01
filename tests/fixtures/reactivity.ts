import { setImmediate } from "node:timers/promises";

import type { QueryClient, QueryKey } from "@tanstack/query-core";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Latch from "effect/Latch";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Scope from "effect/Scope";

import {
  bindReactivityInvalidation,
  QueryClientService,
} from "#effect-api-query/advanced";

import { makeQueryClient } from "./query-cache";

export const nextTurn = Effect.promise(async () => {
  await setImmediate();
});

export const startFlush = (flush: Effect.Effect<void>) =>
  Effect.forkChild(flush, { startImmediately: true });

export const makeReactivityTest = Effect.fnUntraced(
  function* makeReactivityTest(
    onUnregister?: (service: Reactivity.Reactivity) => void
  ) {
    const queryClient = yield* makeQueryClient({
      defaultOptions: { queries: { gcTime: Infinity } },
    });

    const reactivity = yield* Reactivity.make;
    const scope = yield* Scope.fork(yield* Effect.scope);
    let listeners = 0;

    const service: Reactivity.Reactivity = {
      ...reactivity,
      registerUnsafe: (keys, handler) => {
        const unregister = reactivity.registerUnsafe(keys, handler);
        listeners += 1;

        return () => {
          listeners -= 1;
          unregister();
          onUnregister?.(reactivity);
        };
      },
    };

    const bind = (...args: Parameters<typeof bindReactivityInvalidation>) =>
      bindReactivityInvalidation(...args).pipe(
        Effect.provideService(Scope.Scope, scope),
        Effect.provideService(Reactivity.Reactivity, service),
        Effect.provideService(QueryClientService, queryClient)
      );

    return {
      queryClient,
      reactivity,
      bind,
      listeners: () => listeners,
      close: Scope.close(scope, Exit.void),
    };
  }
);

export const holdRefetch = (
  client: QueryClient,
  queryKey: QueryKey,
  hooks?: { readonly start: () => void; readonly finish: () => void }
) => {
  const started = Latch.makeUnsafe();
  const release = Deferred.makeUnsafe<number, Error>();

  client.setQueryDefaults(queryKey, {
    retry: false,
    queryFn: async ({ signal }) => {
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
    finish: Deferred.succeed(release, 2).pipe(Effect.asVoid),
    fail: (error: Error) => Deferred.fail(release, error).pipe(Effect.asVoid),
  };
};
