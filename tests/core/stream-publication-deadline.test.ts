import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { publishStream } from "#effect-api-query/core/stream-publication";

const startPublication = Effect.fnUntraced(function* startPublication(
  size: number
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

  const fiber = yield* publishStream(
    source,
    { size, maxWaitMs: 50 },
    (values) => {
      published.push(values);
    }
  ).pipe(Effect.forkChild);

  return {
    fiber,
    published,
    offer: (value: number) =>
      Queue.offer(queue, value).pipe(Effect.andThen(TestClock.adjust(0))),
    counts: () => ({ pulls, closed }),
  };
});

describe("publication deadlines with TestClock", () => {
  it.effect(
    "flushes quiet batches on a deadline and drops the open batch when interrupted",
    () =>
      Effect.gen(function* flushesQuietBatches() {
        const { fiber, published, offer, counts } = yield* startPublication(10);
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
        const { published, offer } = yield* startPublication(2);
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
