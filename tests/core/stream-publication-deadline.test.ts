import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  streamLiveSnapshots,
  streamPublicationBatches,
} from "#effect-api-query/core/stream-publication";

describe("publication deadlines with TestClock", () => {
  it.effect(
    "publishes the pending snapshot when a pull outlasts the deadline before the timer runs",
    () =>
      Effect.gen(function* flushesElapsedDeadline() {
        let elapsed = 0n;
        const monotonicTimeNanosUnsafe = () => elapsed;

        const clock: Clock.Clock = {
          currentTimeMillisUnsafe: () => 0,
          currentTimeMillis: Effect.succeed(0),
          currentTimeNanosUnsafe: () => 0n,
          currentTimeNanos: Effect.succeed(0n),
          monotonicTimeNanosUnsafe,
          monotonicTimeNanos: Effect.sync(monotonicTimeNanosUnsafe),
          sleep: () => Effect.never,
        };

        const source = Stream.make(1, 2, 3).pipe(
          Stream.rechunk(1),
          Stream.tap((value) =>
            Effect.sync(() => {
              if (value === 3) {
                elapsed = 21_000_000n;
              }
            })
          )
        );

        const snapshots = yield* Stream.runCollect(
          streamLiveSnapshots(source, 20)
        ).pipe(Effect.provideService(Clock.Clock, clock));

        expect(snapshots).toStrictEqual([1, 2, 3]);
      })
  );

  it.effect(
    "flushes quiet batches on a deadline without starting concurrent pulls",
    () =>
      Effect.gen(function* flushesQuietBatchesWithoutConcurrentPulls() {
        const queue = yield* Queue.unbounded<number>();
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

        const pullScope = yield* Scope.fork(yield* Scope.Scope);

        const pull = yield* Stream.toPull(
          streamPublicationBatches(source, 10, 50)
        ).pipe(Scope.provide(pullScope));

        const firstFiber = yield* Effect.forkChild(pull);
        yield* Queue.offer(queue, 1);
        expect(yield* Fiber.join(firstFiber)).toStrictEqual([[1]]);

        const secondFiber = yield* Effect.forkChild(pull);
        yield* Queue.offer(queue, 2);
        yield* TestClock.adjust(49);
        const pullsBeforeDeadline = pulls;
        expect(secondFiber.pollUnsafe()).toBeUndefined();

        yield* TestClock.adjust(1);
        expect(yield* Fiber.join(secondFiber)).toStrictEqual([[2]]);

        const thirdFiber = yield* Effect.forkChild(pull);
        yield* TestClock.adjust(0);
        const pullsAfterDeadline = pulls;
        yield* Queue.offer(queue, 3);
        yield* TestClock.adjust(50);
        expect(yield* Fiber.join(thirdFiber)).toStrictEqual([[3]]);

        const finalPull = yield* Effect.forkChild(pull);
        yield* TestClock.adjust(0);
        yield* Scope.close(pullScope, Exit.void);

        expect({
          pullsBeforeDeadline,
          pullsAfterDeadline,
          closed,
          interrupted: Exit.isFailure(yield* Fiber.await(finalPull)),
        }).toStrictEqual({
          pullsBeforeDeadline: 3,
          pullsAfterDeadline: 3,
          closed: 1,
          interrupted: true,
        });
      })
  );

  it.effect(
    "clears an active deadline when a batch fills by count and starts a fresh window for the next batch",
    () =>
      Effect.gen(function* clearsDeadlineOnCountFlush() {
        const queue = yield* Queue.unbounded<number>();

        const pull = yield* Stream.toPull(
          streamPublicationBatches(Stream.fromQueue(queue), 2, 50)
        );

        const firstFiber = yield* Effect.forkChild(pull);
        yield* Queue.offer(queue, 1);
        expect(yield* Fiber.join(firstFiber)).toStrictEqual([[1]]);

        const secondFiber = yield* Effect.forkChild(pull);
        yield* Queue.offer(queue, 2);
        yield* TestClock.adjust(30);
        expect(secondFiber.pollUnsafe()).toBeUndefined();

        yield* Queue.offer(queue, 3);
        expect(yield* Fiber.join(secondFiber)).toStrictEqual([[2, 3]]);

        const thirdFiber = yield* Effect.forkChild(pull);
        yield* Queue.offer(queue, 4);
        yield* TestClock.adjust(49);
        expect(thirdFiber.pollUnsafe()).toBeUndefined();

        yield* TestClock.adjust(1);
        expect(yield* Fiber.join(thirdFiber)).toStrictEqual([[4]]);
      })
  );

  it.effect(
    "does not flush buffered values when upstream terminates with an interrupt-only cause",
    () =>
      Effect.gen(function* skipsPendingBatchOnUpstreamInterrupt() {
        const emitted: (readonly number[])[] = [];

        const source = Stream.make(1, 2).pipe(
          Stream.concat(Stream.fromEffect(Effect.interrupt))
        );

        const exit = yield* Effect.exit(
          streamPublicationBatches(source, 5, 50).pipe(
            Stream.runForEach((batch) =>
              Effect.sync(() => {
                emitted.push(batch);
              })
            )
          )
        );

        expect(Exit.isFailure(exit)).toBe(true);

        if (Exit.isFailure(exit)) {
          expect(Cause.hasInterruptsOnly(exit.cause)).toBe(true);
        }

        expect(emitted).toStrictEqual([[1]]);
      })
  );
});
