import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { publishStream } from "#effect-api-query/core/stream-publication";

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

describe(publishStream, () => {
  it.effect.prop(
    "publishes the first value alone and then full batches in source order",
    { values: Schema.Array(Schema.Int), batchSize: Size, chunkSize: Size },
    ({ values, batchSize, chunkSize }) =>
      Effect.gen(function* publishesOrderedBatches() {
        const batches: (readonly number[])[] = [];

        yield* publishStream(
          Stream.fromIterable(values).pipe(Stream.rechunk(chunkSize)),
          { size: batchSize },
          (batch) => {
            batches.push(batch);
          }
        );

        expect(batches).toStrictEqual(expectedBatches(values, batchSize));
      }),
    { arbitrary: { runs: 50 } }
  );

  it.effect.prop(
    "publishes the first and last snapshot and only source snapshots in order",
    {
      values: Schema.NonEmptyArray(Schema.Int),
      coalesceMs: Deadline,
      chunkSize: Size,
    },
    ({ values, coalesceMs, chunkSize }) =>
      Effect.gen(function* coalescesInOrder() {
        const snapshots: number[] = [];

        yield* publishStream(
          Stream.fromIterable(values).pipe(Stream.rechunk(chunkSize)),
          { size: "latest", maxWaitMs: coalesceMs },
          (latest) => {
            snapshots.push(...latest);
          }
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
