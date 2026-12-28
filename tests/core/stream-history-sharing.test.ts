import { afterEach, describe, expect, it, vi } from "@effect/vitest";
import type { DefaultOptions, QueryClient } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { createRpcQueryUtils } from "#effect-api-query";

import { fakeFlatClient } from "../fixtures/fake-clients";
import { makeQueryClient } from "../fixtures/query-cache";

const ReadingSchema = Schema.Struct({
  value: Schema.Literals([1, 2]),
  sensor: Schema.Struct({ name: Schema.Literals(["a", "b"]) }),
});

type Reading = typeof ReadingSchema.Type;

const readings = RpcGroup.make(
  Rpc.make("watch", { success: ReadingSchema, stream: true })
);

const makeOptions = (
  values: readonly Reading[],
  policy: {
    readonly maxChunks: number | "unbounded";
    readonly publicationBatchSize?: number;
  }
) =>
  createRpcQueryUtils(readings, {
    client: fakeFlatClient(readings, () => Stream.fromIterable(values)),
  }).watch.streamedOptions(policy);

const recordHistories = (
  queryClient: QueryClient,
  options: ReturnType<typeof makeOptions>
) =>
  Effect.promise(async () => {
    const histories: (readonly Reading[])[] = [];

    queryClient.getQueryCache().subscribe((event) => {
      const history = queryClient.getQueryData(options.queryKey);

      if (
        history !== undefined &&
        event.type === "updated" &&
        event.action.type === "success" &&
        event.action.manual === true
      ) {
        histories.push(history);
      }
    });
    await queryClient.query(options);

    return histories;
  });

const reading = (value: 1 | 2): Reading => ({ value, sensor: { name: "a" } });

const Size = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 }));

describe("sharing in an accumulated history", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.effect.prop(
    "keeps the elements that stay and the reference of an equal history",
    {
      values: Schema.Array(ReadingSchema),
      maxChunks: Schema.Union([Size, Schema.Literal("unbounded")]),
      publicationBatchSize: Size,
    },
    ({ values, maxChunks, publicationBatchSize }) =>
      Effect.gen(function* keepsElements() {
        const histories = yield* recordHistories(
          yield* makeQueryClient(),
          makeOptions(values, { maxChunks, publicationBatchSize })
        );

        const limit = maxChunks === "unbounded" ? Infinity : maxChunks;
        let previous: readonly Reading[] = [];
        let published = 0;

        for (const history of histories) {
          const end = Math.min(
            published === 0 ? 1 : published + publicationBatchSize,
            values.length
          );

          const kept = previous.slice(
            Math.max(0, previous.length + end - published - limit)
          );

          const expected = [...kept, ...values.slice(published, end)].slice(
            -limit
          );

          expect(history).toStrictEqual(expected);

          if (JSON.stringify(expected) === JSON.stringify(previous)) {
            expect(history).toBe(previous);
          } else {
            expect(
              kept.every((element, index) => history[index] === element)
            ).toBe(true);
          }

          previous = history;
          published = end;
        }

        expect(published).toBe(values.length);
      }),
    { arbitrary: { runs: 50 } }
  );

  it.effect(
    "shares equal parts when a publication replaces every element",
    () =>
      Effect.gen(function* sharesReplacedElements() {
        const [first, second] = yield* recordHistories(
          yield* makeQueryClient(),
          makeOptions([reading(1), reading(2)], { maxChunks: 1 })
        );

        expect(second).toStrictEqual([reading(2)]);
        expect(second?.[0]?.sensor).toBe(first?.[0]?.sensor);
      })
  );

  describe.each([{ maxChunks: "unbounded" }, { maxChunks: 100 }] as const)(
    "with maxChunks $maxChunks",
    ({ maxChunks }) => {
      it.effect("does not walk the entire history for each publication", () =>
        Effect.gen(function* publishesInLinearWork() {
          const count = 400;
          const queryClient = yield* makeQueryClient();
          const keys = vi.spyOn(Object, "keys");

          const histories = yield* recordHistories(
            queryClient,
            makeOptions(
              Array.from({ length: count }, (_, index) =>
                reading(index % 2 === 0 ? 1 : 2)
              ),
              { maxChunks }
            )
          );

          const listed = keys.mock.calls.reduce(
            (total, [value]) =>
              total + (Array.isArray(value) ? value.length : 0),
            0
          );

          expect(histories).toHaveLength(count);
          expect(listed).toBeLessThan(count * 10);
        })
      );
    }
  );

  it.effect("applies the sharing policy of the QueryClient", () =>
    Effect.gen(function* appliesClientPolicy() {
      const values = [reading(1), reading(1), reading(1)];
      const shared: unknown[] = [];

      const policies: DefaultOptions[] = [
        { queries: { structuralSharing: false } },
        {
          queries: {
            structuralSharing: (previous, incoming) => {
              shared.push(previous);

              return incoming;
            },
          },
        },
      ];

      for (const defaultOptions of policies) {
        const histories = yield* recordHistories(
          yield* makeQueryClient({ defaultOptions }),
          makeOptions(values, { maxChunks: 1 })
        );

        expect(new Set(histories).size).toBe(3);
      }

      expect(shared.slice(0, 3)).toStrictEqual([
        undefined,
        [reading(1)],
        [reading(1)],
      ]);
    })
  );

  it.effect(
    "shows listeners the original options and keeps their changes",
    () =>
      Effect.gen(function* hidesReplacedOptions() {
        const queryClient = yield* makeQueryClient();
        const seen: unknown[] = [];

        const options = makeOptions([reading(1), reading(2)], {
          maxChunks: "unbounded",
        });

        queryClient.getQueryCache().subscribe(({ query, type }) => {
          if (type === "updated") {
            seen.push(query.options.structuralSharing);
            query.setOptions({ ...query.options, meta: { seen: seen.length } });
          }
        });
        yield* Effect.promise(async () => await queryClient.query(options));

        const query = queryClient
          .getQueryCache()
          .find({ queryKey: options.queryKey });

        expect(new Set(seen)).toStrictEqual(new Set([undefined]));
        expect(query?.options.meta).toStrictEqual({ seen: seen.length });
      })
  );
});
