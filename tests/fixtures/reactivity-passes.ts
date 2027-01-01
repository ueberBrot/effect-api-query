import * as Effect from "effect/Effect";
import { createTrace } from "vitest-spock";

import { nextTurn } from "./async";
import { holdRefetch } from "./query-cache";
import { makeReactivityTest, startFlush } from "./reactivity";

const recordBridge = Effect.fnUntraced(function* recordBridge() {
  const { queryClient, reactivity, bind, listeners, close } =
    yield* makeReactivityTest((service) => {
      service.invalidateUnsafe(["users:2"]);
    });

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
    trace,
    snapshot: () => ({
      started,
      listeners: listeners(),
      returned: [...returned],
      running: [...running],
    }),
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
        startFlush
      ),
    close: Effect.suspend(() => {
      trace.step("close");

      return close;
    }),
    rest: () =>
      trace.step("rest", {
        started,
        closed: listeners() === 0,
        flushes: ["first", "second"].map((name) => [
          name,
          returned.has(name) ? "Returned" : "Waiting",
        ]),
      }),
  };
});

export const histories = [
  { name: "idle", running: 0, close: false },
  { name: "queued", running: 0, close: true },
  { name: "recheck", running: 1, close: false },
  { name: "retire", running: 1, close: true },
  { name: "overlap", running: 2, close: false },
  { name: "reverse", running: 2, close: false },
  { name: "close", running: 2, close: true },
] as const;

export type PassHistory = (typeof histories)[number];

export const recordPasses = Effect.fnUntraced(function* recordPasses({
  name,
  running,
  close,
}: PassHistory) {
  const bridge = yield* recordBridge();

  if (name === "recheck") {
    yield* bridge.trigger(0);
  }

  for (let pass = 0; pass < running; pass += 1) {
    yield* bridge.trigger(pass);
    yield* nextTurn;
  }

  if (close) {
    yield* bridge.trigger(2);
  }

  yield* bridge.flush(
    "first",
    name === "recheck" ? bridge.trigger(1) : Effect.void
  );

  if (close && running > 0) {
    yield* bridge.close;
  }

  yield* bridge.flush("second");

  if (name === "queued") {
    yield* bridge.close;
  }

  if (close) {
    bridge.triggerUnlogged(2);
  }

  yield* nextTurn;
  const early = bridge.snapshot();

  if (running > 0) {
    yield* bridge.finish(name === "reverse" ? 1 : 0);
    yield* nextTurn;
  }

  const middle = bridge.snapshot();

  if (running === 2 || name === "recheck") {
    yield* bridge.finish(name === "reverse" ? 0 : 1);
    yield* nextTurn;
  }

  const late = bridge.snapshot();
  bridge.rest();

  return { trace: bridge.trace, observations: { early, middle, late } };
});
