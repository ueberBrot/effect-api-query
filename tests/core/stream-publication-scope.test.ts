import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import {
  streamLiveSnapshots,
  streamPublicationBatches,
} from "#effect-api-query/core/stream-publication";

const Size = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 }));

const Deadline = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 1000 })
);

const expectedBatches = (
  values: readonly number[],
  batchSize: number
): readonly (readonly number[])[] => {
  const batches: (readonly number[])[] = [];

  for (let start = 1; start < values.length; start += batchSize) {
    batches.push(values.slice(start, start + batchSize));
  }

  return values.length === 0 ? [] : [values.slice(0, 1), ...batches];
};

const isSubsequence = (
  values: readonly number[],
  source: readonly number[]
): boolean => {
  let position = 0;

  for (const value of source) {
    if (position < values.length && values[position] === value) {
      position += 1;
    }
  }

  return position === values.length;
};

describe(streamPublicationBatches, () => {
  it.effect.prop(
    "publishes the first value alone and then full batches in source order",
    { values: Schema.Array(Schema.Int), batchSize: Size, chunkSize: Size },
    ({ values, batchSize, chunkSize }) =>
      Effect.gen(function* publishesOrderedBatches() {
        const batches = yield* Stream.runCollect(
          streamPublicationBatches(
            Stream.fromIterable(values).pipe(Stream.rechunk(chunkSize)),
            batchSize
          )
        );

        expect(batches).toStrictEqual(expectedBatches(values, batchSize));
      }),
    { arbitrary: { runs: 50 } }
  );

  it("interrupts an in-flight no-deadline publication pull when its scope closes", async () => {
    await Effect.runPromise(
      Effect.gen(function* interruptsPullOnScopeClose() {
        const entered = yield* Deferred.make<undefined>();

        const source: Stream.Stream<number> = Stream.fromEffect(
          Effect.gen(function* blockOnSource() {
            yield* Deferred.succeed(entered, undefined);

            return yield* Effect.never;
          })
        );

        const scope = yield* Scope.make();

        const pull = yield* Stream.toPull(
          streamPublicationBatches(source, 2)
        ).pipe(Effect.provideService(Scope.Scope, scope));

        const pullFiber = yield* Effect.forkChild(pull, {
          startImmediately: true,
        });

        yield* Deferred.await(entered);
        yield* Scope.close(scope, Exit.void);

        const exit = yield* Fiber.await(pullFiber);
        expect(Exit.isFailure(exit)).toBe(true);
      })
    );
  });
});

describe(streamLiveSnapshots, () => {
  it.effect.prop(
    "publishes the first and last snapshot and only source snapshots in order",
    {
      values: Schema.NonEmptyArray(Schema.Int),
      coalesceMs: Deadline,
      chunkSize: Size,
    },
    ({ values, coalesceMs, chunkSize }) =>
      Effect.gen(function* coalescesInOrder() {
        const snapshots = yield* Stream.runCollect(
          streamLiveSnapshots(
            Stream.fromIterable(values).pipe(Stream.rechunk(chunkSize)),
            coalesceMs
          )
        );

        expect({
          first: snapshots[0],
          last: snapshots.at(-1),
          subsequence: isSubsequence(snapshots, values),
        }).toStrictEqual({
          first: values[0],
          last: values.at(-1),
          subsequence: true,
        });
      }),
    { arbitrary: { runs: 50 } }
  );
});
