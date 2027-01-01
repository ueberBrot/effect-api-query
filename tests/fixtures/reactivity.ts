import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Scope from "effect/Scope";

import {
  bindReactivityInvalidation,
  QueryClientService,
} from "#effect-api-query/advanced";

import { makeQueryClient } from "./query-cache";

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
