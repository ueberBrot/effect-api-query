import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { publishStream } from "#effect-api-query/core/stream-publication";

import { StreamSize } from "../fixtures/stream-publications";

const BatchSize = Schema.Union([StreamSize, Schema.Literal("latest")]);

const expectedBatches = (
  values: readonly number[],
  batchSize: typeof BatchSize.Type
): readonly (readonly number[])[] => {
  if (batchSize === "latest") {
    return [values.slice(0, 1), values.slice(1).slice(-1)].filter(
      ({ length }) => length > 0
    );
  }

  const batches: (readonly number[])[] = [];

  for (let start = 1; start < values.length; start += batchSize) {
    batches.push(values.slice(start, start + batchSize));
  }

  return values.length === 0 ? [] : [values.slice(0, 1), ...batches];
};

describe(publishStream, () => {
  it.effect.prop(
    "publishes the first value alone and then full batches in source order, or only the latest value",
    {
      values: Schema.Array(Schema.Int),
      batchSize: BatchSize,
      chunkSize: StreamSize,
    },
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
});
