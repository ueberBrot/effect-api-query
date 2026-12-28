import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { recoverStream } from "#effect-api-query/advanced";
import type { StreamConnectionState } from "#effect-api-query/advanced";

import {
  finalizerStyles,
  releaseDefects,
  withFinalizer,
} from "../fixtures/stream-finalizers";

it.effect(
  "closes each recovery attempt before reconnecting and closes the active attempt when the consumer stops",
  () =>
    Effect.gen(function* closesAttempts() {
      let attempts = 0;
      let active = 0;
      let largest = 0;

      const values = yield* recoverStream({
        connect: () =>
          Stream.unwrap(
            Effect.acquireRelease(
              Effect.sync(() => {
                active += 1;
                largest = Math.max(largest, active);
                attempts += 1;

                return attempts;
              }),
              () =>
                Effect.sync(() => {
                  active -= 1;
                })
            ).pipe(
              Effect.map((attempt) =>
                attempt <= 100 ? Stream.fail("offline") : Stream.make(1, 2)
              )
            )
          ),
        cursor: (value) => value,
        retryDelay: (_cause, attempt) => (attempt <= 100 ? 0 : undefined),
      }).pipe(Stream.take(1), Stream.runCollect);

      expect({ values, attempts, active, largest }).toStrictEqual({
        values: [1],
        attempts: 101,
        active: 0,
        largest: 1,
      });
    })
);

const runningTotals = (steps: readonly number[]) => {
  let total = 0;

  return steps.map((step) => {
    total += step;

    return total;
  });
};

const Attempt = Schema.Struct({
  replayed: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
  delivered: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
});

it.effect.prop(
  "delivers every event once, reconnects at the last accepted cursor, and reports each gap",
  {
    increments: Schema.NonEmptyArray(Schema.Literals([1, 2, 3])),
    attempts: Schema.Array(Attempt),
  },
  ({ increments, attempts }) =>
    Effect.gen(function* resumesAcceptedCursors() {
      const events = runningTotals(increments);

      const cursors = [
        0,
        ...runningTotals(attempts.map(({ delivered }) => delivered)).map(
          (count) => events[Math.min(count, events.length) - 1] ?? 0
        ),
      ];

      let retries = -1;

      const connecting = cursors.map((cursor, index) => {
        retries = cursor > (cursors[index - 1] ?? cursor) ? 1 : retries + 1;

        return { status: "connecting", cursor, attempt: retries };
      });

      const connections: number[] = [];
      const states: StreamConnectionState<string>[] = [];
      const gaps: number[][] = [];

      const values = yield* Stream.runCollect(
        recoverStream({
          connect: (cursor) => {
            const attempt = attempts[connections.length];
            const accepted = events.filter((event) => event <= cursor).length;
            connections.push(cursor);

            return attempt === undefined
              ? Stream.fromIterable(events)
              : Stream.fromIterable(
                  events.slice(
                    Math.max(0, accepted - attempt.replayed),
                    accepted + attempt.delivered
                  )
                ).pipe(Stream.concat(Stream.fail("offline")));
          },
          cursor: (value) => value,
          retryDelay: () => 0,
          onGap: (previous, next) =>
            Effect.sync(() => {
              gaps.push([previous, next]);
            }),
          onState: (state) =>
            Effect.sync(() => {
              states.push(state);
            }),
        })
      );

      expect({
        values,
        connections,
        gaps,
        connecting: states.filter((state) => state.status === "connecting"),
        lateResets: states.filter(
          (state) => state.status === "connected" && state.attempt !== 0
        ),
        last: states.at(-1),
      }).toStrictEqual({
        values: events,
        connections: cursors,
        gaps: events.flatMap((event, index) =>
          increments[index] === 1 ? [] : [[events[index - 1] ?? 0, event]]
        ),
        connecting,
        lateResets: [],
        last: { status: "completed", cursor: events.at(-1) },
      });
    }),
  { arbitrary: { runs: 50 } }
);

it.effect(
  "refreshes authoritative reads after replay expiry before reconnecting at their cursor",
  () =>
    Effect.gen(function* refreshesExpiredReplay() {
      const order: string[] = [];

      const values = yield* Stream.runCollect(
        recoverStream({
          initialCursor: 4,
          connect: (cursor) => {
            order.push(`connect:${cursor}`);

            return cursor === 4
              ? Stream.fail("expired" as const)
              : Stream.succeed(11);
          },
          cursor: (value) => value,
          retryDelay: (_cause, attempt) => (attempt === 1 ? 0 : undefined),
          isReplayExpired: (cause) => Cause.hasFails(cause),
          onReplayExpired: () =>
            Effect.sync(() => {
              order.push("refresh");

              return 10;
            }),
        })
      );

      expect(order).toStrictEqual(["connect:4", "refresh", "connect:10"]);
      expect(values).toStrictEqual([11]);
    })
);

it.effect(
  "preserves the complete Cause when retries stop and counts retries since the last accepted event",
  () =>
    Effect.gen(function* preservesRetryFailureCause() {
      const cause = Cause.combine(
        Cause.fail("offline"),
        Cause.die(new Error("defect"))
      );

      let connections = 0;

      const exit = yield* Effect.exit(
        Stream.runDrain(
          recoverStream({
            connect: () => {
              connections += 1;

              return Stream.succeed(Math.min(connections, 4)).pipe(
                Stream.concat(Stream.failCause(cause))
              );
            },
            cursor: (value) => value,
            retryDelay: (_cause, attempt) => (attempt <= 2 ? 0 : undefined),
          })
        )
      );

      expect(connections).toBe(6);
      expect(Exit.isFailure(exit) && Equal.equals(exit.cause, cause)).toBe(
        true
      );
    })
);

describe.each(
  finalizerStyles.flatMap((finalizer) =>
    (["completion", "failure"] as const).map((ending) => ({
      finalizer,
      ending,
    }))
  )
)(
  "$finalizer recovery cleanup after stream $ending",
  ({ finalizer, ending }) => {
    it.effect("classifies and preserves the complete attempt Cause", () =>
      Effect.gen(function* preservesAttemptCause() {
        const streamCause = Cause.combine(
          Cause.fail("offline"),
          Cause.die(new Error("source defect"))
        );

        const values =
          ending === "completion"
            ? Stream.succeed(1)
            : Stream.succeed(1).pipe(
                Stream.concat(Stream.failCause(streamCause))
              );

        const release = Effect.failCause(releaseDefects);
        const source = withFinalizer(finalizer, values, release);
        const direct = yield* Effect.exit(Stream.runCollect(source));

        if (Exit.isSuccess(direct)) {
          throw new TypeError("Expected a failed client stream");
        }

        const retries: { cause: Cause.Cause<string>; attempt: number }[] = [];
        const states: StreamConnectionState<string>[] = [];

        const exit = yield* recoverStream({
          connect: () => source,
          cursor: (value) => value,
          retryDelay: (cause, attempt): undefined => {
            retries.push({ cause, attempt });
          },
          onState: (state) =>
            Effect.sync(() => {
              states.push(state);
            }),
        }).pipe(Stream.runCollect, Effect.exit);

        expect(
          Exit.isFailure(exit) && Equal.equals(exit.cause, direct.cause)
        ).toBe(true);
        expect(retries).toStrictEqual([{ cause: direct.cause, attempt: 1 }]);
        expect(states.at(-1)).toStrictEqual({
          status: "failed",
          cursor: 1,
          cause: direct.cause,
        });
      })
    );
  }
);

it.effect(
  "interrupts retry backoff without starting another connection or refresh",
  () =>
    Effect.gen(function* interruptsRecoveryBackoff() {
      const backingOff = yield* Deferred.make<boolean>();
      const states: string[] = [];
      let connections = 0;
      let refreshes = 0;

      const fiber = yield* Stream.runDrain(
        recoverStream({
          connect: () => {
            connections += 1;

            return Stream.fail("expired");
          },
          cursor: (value: number) => value,
          retryDelay: () => "1 hour",
          isReplayExpired: () => true,
          onReplayExpired: () =>
            Effect.sync(() => {
              refreshes += 1;

              return 100;
            }),
          onState: (state) =>
            Effect.gen(function* onState() {
              states.push(state.status);

              if (state.status === "backing-off") {
                yield* Deferred.succeed(backingOff, true);
              }
            }),
        })
      ).pipe(Effect.forkChild);

      yield* Deferred.await(backingOff);
      yield* Fiber.interrupt(fiber);
      yield* TestClock.adjust("2 hours");
      expect(connections).toBe(1);
      expect(refreshes).toBe(0);
      expect(states.at(-1)).toBe("stopped");
    })
);

it.effect(
  "keeps cursor state separate for repeated consumptions and stops expired replay without a refresh hook",
  () =>
    Effect.gen(function* isolatesConsumptionCursors() {
      const cursors: number[] = [];

      const source = recoverStream({
        initialCursor: 3,
        connect: (cursor) => {
          cursors.push(cursor);

          return Stream.make(3, 4);
        },
        cursor: (value) => value,
        retryDelay: (_cause, attempt) => (attempt < 1 ? 0 : undefined),
      });

      expect(yield* Stream.runCollect(source)).toStrictEqual([4]);
      expect(yield* Stream.runCollect(source)).toStrictEqual([4]);
      expect(cursors).toStrictEqual([3, 3]);
      const cause = Cause.fail("expired");

      const exit = yield* Stream.runDrain(
        recoverStream({
          connect: () => Stream.failCause(cause),
          cursor: (value: number) => value,
          retryDelay: () => 0,
          isReplayExpired: () => true,
        })
      ).pipe(Effect.exit);

      expect(Exit.isFailure(exit) && Equal.equals(exit.cause, cause)).toBe(
        true
      );
    })
);

it.effect(
  "interrupts an in-progress replay refresh before another connection starts",
  () =>
    Effect.gen(function* interruptsReplayRefresh() {
      const refreshing = yield* Deferred.make<boolean>();
      const states: string[] = [];
      let connections = 0;

      const fiber = yield* recoverStream({
        connect: () => {
          connections += 1;

          return Stream.fail("expired");
        },
        cursor: (value: number) => value,
        retryDelay: () => 0,
        isReplayExpired: () => true,
        onReplayExpired: () =>
          Deferred.succeed(refreshing, true).pipe(Effect.andThen(Effect.never)),
        onState: (state) =>
          Effect.sync(() => {
            states.push(state.status);
          }),
      }).pipe(Stream.runDrain, Effect.forkChild);

      yield* Deferred.await(refreshing);
      yield* Fiber.interrupt(fiber);
      expect(connections).toBe(1);
      expect(states.at(-1)).toBe("stopped");
    })
);

it.effect(
  "preserves refresh failure after closing the opaque replay attempt",
  () =>
    Effect.gen(function* failedOpaqueRefresh() {
      const order: string[] = [];

      const failure = Cause.combine(
        Cause.fail("refresh failed"),
        Cause.die("refresh defect")
      );

      const exit = yield* recoverStream({
        initialCursor: "checkpoint",
        cursorPolicy: { accept: (previous, next) => previous !== next },
        connect: () =>
          Stream.fail("expired").pipe(
            Stream.ensuring(
              Effect.sync(() => {
                order.push("closed");
              })
            )
          ),
        cursor: (value: string) => value,
        retryDelay: () => {
          order.push("retry");

          return 0;
        },
        isReplayExpired: () => true,
        onReplayExpired: () =>
          Effect.sync(() => {
            order.push("refresh");
          }).pipe(Effect.andThen(Effect.failCause(failure))),
        onState: (state) =>
          Effect.sync(() => {
            if (state.status === "failed") {
              order.push("failed");
            }
          }),
      }).pipe(Stream.runDrain, Effect.exit);

      expect(order).toStrictEqual(["closed", "retry", "refresh", "failed"]);
      expect(Exit.isFailure(exit) && Equal.equals(exit.cause, failure)).toBe(
        true
      );
    })
);

it.effect(
  "allows application ordering for negative fractional numeric cursors",
  () =>
    Effect.gen(function* customNumericOrder() {
      const gaps: number[][] = [];

      const values = yield* recoverStream({
        initialCursor: -0.5,
        cursorPolicy: {
          accept: (previous, next) => next < previous,
          isGap: (previous, next) => previous - next > 0.5,
        },
        connect: () => Stream.make(-1, -1, -0.5, -2),
        cursor: (value) => value,
        retryDelay: (): undefined => undefined,
        onGap: (previous, next) =>
          Effect.sync(() => {
            gaps.push([previous, next]);
          }),
      }).pipe(Stream.runCollect);

      expect(values).toStrictEqual([-1, -2]);
      expect(gaps).toStrictEqual([[-1, -2]]);
    })
);

it.effect("retries a rejected gap from the previous structured cursor", () =>
  Effect.gen(function* retriesRejectedGap() {
    const cursors: { readonly offset: number }[] = [];
    const checkpoint = { offset: 10 };
    let gaps = 0;

    const source = recoverStream({
      initialCursor: checkpoint,
      cursorPolicy: {
        accept: (previous, next) => next.offset > previous.offset,
        isGap: (previous, next) => next.offset > previous.offset + 1,
      },
      connect: (cursor) => {
        cursors.push(cursor);

        return Stream.succeed({ offset: 12 });
      },
      cursor: (value) => value,
      retryDelay: (_cause, attempt) => (attempt === 1 ? 0 : undefined),
      onGap: () =>
        Effect.suspend(() => {
          gaps += 1;

          return gaps === 1 ? Effect.fail("gap refresh failed") : Effect.void;
        }),
    });

    expect(yield* Stream.runCollect(source)).toStrictEqual([{ offset: 12 }]);
    expect(yield* Stream.runCollect(source)).toStrictEqual([{ offset: 12 }]);
    expect(cursors).toStrictEqual([checkpoint, checkpoint, checkpoint]);
    expect(gaps).toBe(3);
  })
);

it.effect("counts retries while the gap refresh keeps failing", () =>
  Effect.gen(function* countsFailedGaps() {
    let connections = 0;

    const exit = yield* recoverStream({
      connect: () => {
        connections += 1;

        return Stream.succeed(2);
      },
      cursor: (value) => value,
      retryDelay: (_cause, attempt) => (attempt <= 2 ? 0 : undefined),
      onGap: () => Effect.fail("gap refresh failed"),
    }).pipe(Stream.runDrain, Effect.exit);

    expect(connections).toBe(3);
    expect(exit).toStrictEqual(Exit.fail("gap refresh failed"));
  })
);

it.effect("waits for the retry delay before it connects again", () =>
  Effect.gen(function* waitsForRetryDelay() {
    let connections = 0;

    const fiber = yield* recoverStream({
      connect: () => {
        connections += 1;

        return connections === 1 ? Stream.fail("offline") : Stream.make(1);
      },
      cursor: (value: number) => value,
      retryDelay: (_cause, attempt) => (attempt === 1 ? "1 minute" : undefined),
    }).pipe(
      Stream.take(1),
      Stream.runCollect,
      Effect.forkChild({ startImmediately: true })
    );

    yield* TestClock.adjust("59 seconds");
    expect(connections).toBe(1);
    yield* TestClock.adjust("1 second");
    expect(yield* Fiber.join(fiber)).toStrictEqual([1]);
  })
);
