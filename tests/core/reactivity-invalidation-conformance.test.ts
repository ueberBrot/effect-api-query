import { setImmediate } from "node:timers/promises";

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { createTrace } from "vitest-spock";

import { holdRefetch, makeReactivityTest } from "../fixtures/reactivity";
import { checkTrace } from "../fixtures/spec-trace";

const nextTurn = Effect.promise(async () => {
  await setImmediate();
});

const recordBridge = Effect.fnUntraced(function* recordBridge() {
  const { queryClient, reactivity, bind, listeners, close } =
    yield* makeReactivityTest();

  const returned = new Set<string>();

  const trace = createTrace({
    queued: false,
    started: 0,
    running: [],
    closed: false,
  });

  const running = new Set<number>();
  let started = 0;

  const passes = [0, 1, 2].map((pass) =>
    holdRefetch(queryClient, ["pass", pass], {
      start: () => {
        started += 1;
        running.add(pass);
        trace.step("dispatch", { started, running: [...running] });
      },
      finish: () => {
        running.delete(pass);
        trace.step("finish", [pass], { running: [...running] });
      },
    })
  );

  const bridge = yield* bind(
    passes.map(({ queryKey }, pass) => ({
      keys: [`users:${pass}`],
      filter: { queryKey, refetchType: "all" },
    }))
  );

  const triggerUnlogged = (pass: number) => {
    reactivity.invalidateUnsafe([`users:${pass}`]);
  };

  return {
    dispatched: (pass: number) => passes[pass]?.started ?? Effect.void,
    finish: (pass: number) => passes[pass]?.finish ?? Effect.void,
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

      return close;
    }),
    check: Effect.gen(function* checkBridge() {
      for (let turn = 0; turn < 50 && returned.size < 2; turn += 1) {
        yield* nextTurn;
      }

      trace.step("rest", {
        started,
        closed: listeners() === 0,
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
