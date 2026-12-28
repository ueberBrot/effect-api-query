import { describe, expect, it } from "@effect/vitest";
import { QueryClient } from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { createTrace } from "vitest-spock";

import { createRpcQueryUtils } from "#effect-api-query";

import { captureFailure } from "../fixtures/async";
import { fakeFlatClient } from "../fixtures/fake-clients";
import { checkTrace } from "../fixtures/spec-trace";

type RefetchMode = "reset" | "append" | "replace";

const historyRpc = RpcGroup.make(
  Rpc.make("history", { success: Schema.Int, stream: true })
);

const afterMicrotasks = async (
  count: number,
  run: () => void
): Promise<void> => {
  if (count === 0) {
    run();

    return;
  }

  await Promise.resolve();
  await afterMicrotasks(count - 1, run);
};

const recordFetches = Effect.fnUntraced(function* recordFetches(
  mode: RefetchMode
) {
  const queryClient = new QueryClient();
  const trace = createTrace({ data: [], fetched: false });
  let source = yield* Queue.unbounded<"emit" | "end">();
  const taken = yield* Queue.unbounded<"emit" | "end">();
  let fetch = -1;
  let seeding = false;
  let hasSettled = false;
  let cancelDelay: number | undefined;

  let cancelled: Parameters<typeof trace.step> | undefined;

  const recordCancellation = () => {
    if (cancelled !== undefined) {
      trace.step(...cancelled);
      cancelled = undefined;
    }
  };

  const record = (...step: Parameters<typeof trace.step>) => {
    const [action] = step;

    if (action === "settle") {
      cancelled = undefined;
    } else {
      recordCancellation();
    }

    trace.step(...step);
  };

  const cancel = () => {
    void queryClient.cancelQueries();

    if (!hasSettled) {
      cancelled = ["cancel", [fetch], observe()];
    }
  };

  const { history } = createRpcQueryUtils(historyRpc, {
    client: fakeFlatClient(historyRpc, () => {
      const current = fetch;
      const steps = source;

      return Stream.fromPull(
        Effect.succeed(
          Effect.gen(function* pullNextStep() {
            const step = yield* Queue.take(steps);
            record(step, [current]);

            if (cancelDelay !== undefined) {
              void afterMicrotasks(cancelDelay, cancel);
              cancelDelay = undefined;
            }

            Queue.offerUnsafe(taken, step);

            return yield* step === "end"
              ? Cause.done()
              : Effect.succeed([current] as const);
          })
        )
      );
    }),
  });

  const options = history.streamedOptions({
    maxChunks: "unbounded",
    refetchMode: mode,
  });

  const settled = yield* Queue.unbounded<number>();

  const observe = () => ({
    data: queryClient.getQueryData(options.queryKey) ?? [],
  });

  const nameWrite = () => {
    if (seeding) {
      return "seed";
    }

    return mode === "replace" && fetch > 0 ? "replace" : "publish";
  };

  queryClient.getQueryCache().subscribe((event) => {
    if (event.type === "updated" && event.action.type === "success") {
      hasSettled ||= event.action.manual !== true;
      record(
        event.action.manual === true ? nameWrite() : "settle",
        [fetch],
        observe()
      );
    }
  });

  const send = (step: "emit" | "end") =>
    Queue.offer(source, step).pipe(Effect.andThen(Queue.take(taken)));

  return {
    start: Effect.gen(function* startFetch() {
      source = yield* Queue.unbounded<"emit" | "end">();
      fetch += 1;
      hasSettled = false;
      const current = fetch;
      const query = captureFailure(queryClient.query(options));
      record("start", [current], observe());
      void query.then(() => Queue.offerUnsafe(settled, current));
    }),
    send,
    settled: Queue.take(settled),
    seed: Effect.sync(() => {
      seeding = true;
      queryClient.setQueryData(options.queryKey, [3]);
      seeding = false;
    }),
    cancelInFlight: (delay: number, step: "emit" | "end" = "emit") =>
      Effect.suspend(() => {
        cancelDelay = delay;

        return send(step);
      }).pipe(Effect.andThen(Queue.take(settled))),
    check: Effect.promise(async () => {
      recordCancellation();

      return await checkTrace("stream_refetch", mode, trace);
    }),
  };
});

const modes = ["reset", "append", "replace"] as const;

describe.each(modes)("refetchMode %s", (mode) => {
  describe.each([0, 1, 2, 3, 4])(
    "a value %i microtasks before the cancellation",
    (delay) => {
      it.effect("is ignored as the spec allows", () =>
        Effect.gen(function* recordCancellation() {
          const query = yield* recordFetches(mode);
          yield* query.start;
          yield* query.send("emit");
          yield* query.send("emit");
          yield* query.send("end");
          yield* query.settled;
          yield* query.start;
          yield* query.send("emit");
          yield* query.cancelInFlight(delay);
          yield* query.start;
          yield* query.send("emit");
          yield* query.send("end");
          yield* query.settled;
          const outcome = yield* query.check;

          expect(outcome).toStrictEqual({ kind: "matches" });
        })
      );
    }
  );
});

describe.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])(
  "a replacement cancelled %i microtasks after its stream ends",
  (delay) => {
    it.effect("is written or dropped as the spec allows", () =>
      Effect.gen(function* recordLateCancellation() {
        const query = yield* recordFetches("replace");
        yield* query.start;
        yield* query.send("emit");
        yield* query.send("end");
        yield* query.settled;
        yield* query.start;
        yield* query.send("emit");
        yield* query.cancelInFlight(delay, "end");
        const outcome = yield* query.check;

        expect(outcome).toStrictEqual({ kind: "matches" });
      })
    );
  }
);

describe.each([
  { name: "the first value", steps: ["emit", "end"] as const },
  { name: "an empty refetch", steps: ["end"] as const },
])("$name after a reset", ({ steps }) => {
  it.effect("replaces a seed as the spec allows", () =>
    Effect.gen(function* recordSeed() {
      const query = yield* recordFetches("reset");
      yield* query.start;
      yield* query.send("emit");
      yield* query.send("end");
      yield* query.settled;
      yield* query.start;
      yield* query.seed;

      for (const step of steps) {
        yield* query.send(step);
      }

      yield* query.settled;
      const outcome = yield* query.check;

      expect(outcome).toStrictEqual({ kind: "matches" });
    })
  );
});
