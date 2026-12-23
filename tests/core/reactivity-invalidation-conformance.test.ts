import { setImmediate } from "node:timers/promises";

import { describe, expect, it } from "@effect/vitest";
import { QueryClient } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Scope from "effect/Scope";
import { createTrace } from "vitest-spock";

import {
  bindReactivityInvalidation,
  QueryClientService,
} from "#effect-api-query/advanced";

import { gate } from "../fixtures/async";
import { checkTrace } from "../fixtures/spec-trace";

const nextTurn = Effect.promise(async () => {
  await setImmediate();
});

const recordBridge = Effect.fnUntraced(function* recordBridge() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity } },
  });

  const reactivity = yield* Reactivity.make;
  const scope = yield* Scope.make();
  const returned = new Set<string>();

  const trace = createTrace({
    queued: false,
    started: 0,
    running: [],
    closed: false,
    listening: true,
  });

  const running = new Set<number>();
  let listeners = 0;
  let started = 0;

  const passes = [0, 1, 2].map((pass) => {
    const dispatched = gate();
    const refetched = gate();
    const queryKey = ["pass", pass];
    queryClient.setQueryDefaults(queryKey, {
      queryFn: async () => {
        started += 1;
        running.add(pass);
        trace.step("dispatch", { started, running: [...running] });
        dispatched.open();
        await refetched.promise;
        running.delete(pass);
        trace.step("finish", [pass], { running: [...running] });

        return "new";
      },
    });

    queryClient.setQueryData(queryKey, "old");

    return { queryKey, dispatched: dispatched.promise, finish: refetched.open };
  });

  const bridge = yield* bindReactivityInvalidation(
    passes.map(({ queryKey }, pass) => ({
      keys: [`users:${pass}`],
      filter: { queryKey, refetchType: "all" },
    }))
  ).pipe(
    Effect.provideService(Scope.Scope, scope),
    Effect.provideService(Reactivity.Reactivity, {
      ...reactivity,
      registerUnsafe: (keys, handler) => {
        const unregister = reactivity.registerUnsafe(keys, handler);
        listeners += 1;

        return () => {
          listeners -= 1;
          unregister();
        };
      },
    }),
    Effect.provideService(QueryClientService, queryClient)
  );

  const triggerUnlogged = (pass: number) => {
    reactivity.invalidateUnsafe([`users:${pass}`]);
  };

  return {
    dispatched: (pass: number) =>
      Effect.promise(async () => {
        await passes[pass]?.dispatched;
      }),
    finish: (pass: number) =>
      Effect.sync(() => {
        passes[pass]?.finish();
      }),
    trigger: (pass: number) =>
      Effect.sync(() => {
        trace.step("trigger");
        triggerUnlogged(pass);
      }),
    triggerUnlogged,
    flush: (name: string, onReturn: Effect.Effect<void> = Effect.void) =>
      Effect.sync(() => trace.step("flush", [name])).pipe(
        Effect.andThen(bridge.flush),
        Effect.andThen(
          Effect.sync(() => {
            returned.add(name);
            trace.step("return_flush", [name]);
          })
        ),
        Effect.andThen(onReturn),
        Effect.forkChild({ startImmediately: true })
      ),
    close: Effect.suspend(() => {
      trace.step("close");

      return Scope.close(scope, Exit.void);
    }),
    check: Effect.gen(function* checkBridge() {
      for (let turn = 0; turn < 50 && returned.size < 2; turn += 1) {
        yield* nextTurn;
      }

      trace.step("rest", {
        started,
        listening: listeners > 0,
        flushes: ["first", "second"].map((name) => [
          name,
          returned.has(name) ? "Returned" : "Waiting",
        ]),
      });

      return yield* Effect.promise(
        async () => await checkTrace("reactivity_invalidation", "bridge", trace)
      );
    }),
  };
});

describe("reactivity invalidation spec", () => {
  it.effect(
    "a woken flush waits again for a trigger that arrives before it, as the spec allows",
    () =>
      Effect.gen(function* recordRecheck() {
        const bridge = yield* recordBridge();
        yield* bridge.trigger(0);
        yield* bridge.trigger(0);
        yield* bridge.dispatched(0);
        yield* bridge.flush("first", bridge.trigger(1));
        yield* bridge.flush("second");
        yield* bridge.finish(0);
        yield* bridge.dispatched(1);
        yield* nextTurn;
        yield* bridge.finish(1);
        const outcome = yield* bridge.check;

        expect(outcome).toStrictEqual({ kind: "matches" });
      })
  );

  it.effect(
    "a closed bridge drops queued work and lets running passes end, as the spec allows",
    () =>
      Effect.gen(function* recordClose() {
        const bridge = yield* recordBridge();
        yield* bridge.trigger(0);
        yield* bridge.dispatched(0);
        yield* bridge.trigger(1);
        yield* bridge.dispatched(1);
        yield* bridge.trigger(2);
        yield* bridge.flush("first");
        yield* bridge.close;
        yield* bridge.flush("second");
        bridge.triggerUnlogged(2);
        yield* bridge.finish(0);
        yield* nextTurn;
        yield* bridge.finish(1);
        const outcome = yield* bridge.check;

        expect(outcome).toStrictEqual({ kind: "matches" });
      })
  );

  it.effect("a close wakes a flush of queued work, as the spec requires", () =>
    Effect.gen(function* recordWakeUp() {
      const bridge = yield* recordBridge();
      yield* bridge.trigger(0);
      yield* bridge.flush("first");
      yield* bridge.flush("second");
      yield* bridge.close;
      const outcome = yield* bridge.check;

      expect(outcome).toStrictEqual({ kind: "matches" });
    })
  );
});
