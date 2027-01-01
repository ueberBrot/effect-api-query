import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { publishStream } from "#effect-api-query/core/stream-publication";

import { observeWindow, offerAtCurrentTime } from "../fixtures/observe-window";
import { expectedWindow, WindowCase } from "../fixtures/stream-window";

const startPublication = Effect.fnUntraced(function* startPublication(
  size: number | "latest",
  maxWaitMs: number
) {
  const queue = yield* Queue.unbounded<number>();
  const published: (readonly number[])[] = [];
  let pulls = 0;
  let closed = 0;

  const source = Stream.fromPull(
    Effect.succeed(
      Effect.gen(function* pullOne() {
        pulls += 1;
        const value = yield* Queue.take(queue);

        return [value] as const;
      })
    )
  ).pipe(
    Stream.ensuring(
      Effect.sync(() => {
        closed += 1;
      })
    )
  );

  const fiber = yield* publishStream(source, { size, maxWaitMs }, (values) => {
    published.push(values);
  }).pipe(Effect.forkChild);

  return {
    fiber,
    published,
    offer: (value: number) => offerAtCurrentTime(queue, value),
    counts: () => ({ pulls, closed }),
  };
});

describe("publication deadlines with TestClock", () => {
  it.effect.prop(
    "publishes RPC histories and live snapshots at the first count or time boundary",
    WindowCase.fields,
    (scenario) =>
      Effect.gen(function* checkWindow() {
        const actual = yield* observeWindow(scenario);
        expect(actual).toStrictEqual(expectedWindow(scenario));
      }),
    { arbitrary: { runs: 50 } }
  );

  it.effect.prop(
    "keeps the first pending deadline when later values arrive and discards the next window on interruption",
    {
      pending: Schema.NonEmptyArray(Schema.Int).check(Schema.isMaxLength(6)),
      latest: Schema.Boolean,
      deadline: Schema.Int.check(
        Schema.isBetween({ minimum: 2, maximum: 100 })
      ),
    },
    ({ pending, latest, deadline }) =>
      Effect.gen(function* pendingWindow() {
        const { offer, published, fiber, counts } = yield* startPublication(
          latest ? "latest" : pending.length + 1,
          deadline
        );

        yield* offer(0);
        yield* offer(pending[0]);
        yield* TestClock.adjust(deadline - 1);

        for (const value of pending.slice(1)) {
          yield* offer(value);
        }

        expect(published).toStrictEqual([[0]]);
        yield* TestClock.adjust(1);
        const expected = [[0], latest ? pending.slice(-1) : pending];
        expect(published).toStrictEqual(expected);

        yield* offer(1);
        yield* Fiber.interrupt(fiber);
        yield* TestClock.adjust(deadline);
        expect(published).toStrictEqual(expected);
        expect(counts().closed).toBe(1);
      }),
    { arbitrary: { runs: 50 } }
  );

  it.effect(
    "flushes quiet batches on a deadline and drops the open batch when interrupted",
    () =>
      Effect.gen(function* flushesQuietBatches() {
        const { fiber, published, offer, counts } = yield* startPublication(
          10,
          50
        );

        yield* offer(1);
        expect(published).toStrictEqual([[1]]);

        yield* offer(2);
        yield* TestClock.adjust(49);
        expect(published).toStrictEqual([[1]]);

        yield* TestClock.adjust(1);
        expect(published).toStrictEqual([[1], [2]]);
        const waiting = counts();

        yield* offer(3);
        yield* Fiber.interrupt(fiber);
        yield* TestClock.adjust(50);
        expect(published).toStrictEqual([[1], [2]]);
        expect({ waiting, interrupted: counts() }).toStrictEqual({
          waiting: { pulls: 3, closed: 0 },
          interrupted: { pulls: 4, closed: 1 },
        });
      })
  );

  it.effect(
    "starts a fresh window for the next batch when a batch fills by count",
    () =>
      Effect.gen(function* restartsDeadlineOnCountFlush() {
        const { published, offer } = yield* startPublication(2, 50);
        yield* offer(1);
        yield* offer(2);
        yield* TestClock.adjust(30);
        yield* offer(3);
        expect(published).toStrictEqual([[1], [2, 3]]);

        yield* offer(4);
        yield* TestClock.adjust(49);
        expect(published).toStrictEqual([[1], [2, 3]]);

        yield* TestClock.adjust(1);
        expect(published).toStrictEqual([[1], [2, 3], [4]]);
      })
  );
});
