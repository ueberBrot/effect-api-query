import { describe, expect, it } from "@effect/vitest";
import { hashKey, QueryClient, QueryObserver } from "@tanstack/query-core";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  configureUtils,
  createHttpApiQueryUtils,
  createRpcQueryUtils,
} from "#effect-api-query";

import { captureFailure } from "../fixtures/async";
import {
  makeRpcTestClient,
  makeUnusedRpcClient,
  makeWatchUtils,
  watchGroup,
} from "../fixtures/effect-rpc";
import { makeStubHttpClient } from "../fixtures/http-client";
import { makeQueryClient, waitForQueryState } from "../fixtures/query-cache";

describe.each(["rpc", "http"] as const)("publication adapter %s", (adapter) => {
  it.effect(
    "batches $adapter publications while preserving ordered elements and immutable histories",
    () =>
      Effect.gen(function* batchesOrderedPublications() {
        const client = yield* makeRpcTestClient(watchGroup, {
          watch: () => Stream.make(1, 2, 3, 4, 5, 6),
        });

        const rpc = createRpcQueryUtils(watchGroup, {
          client,
          keyPrefix: ["publication"],
        });

        const api = HttpApi.make("publication").add(
          HttpApiGroup.make("events").add(
            HttpApiEndpoint.get("watch", "/watch", {
              success: HttpApiSchema.StreamSse({ data: Schema.Int }),
            })
          )
        );

        const httpClient = yield* makeStubHttpClient(
          api,
          () =>
            new Response(
              "data: 1\n\ndata: 2\n\ndata: 3\n\ndata: 4\n\ndata: 5\n\ndata: 6\n\n",
              {
                headers: { "content-type": "text/event-stream" },
              }
            )
        );

        const http = createHttpApiQueryUtils(api, {
          client: httpClient,
          keyPrefix: ["publication"],
        });

        const leaf = adapter === "rpc" ? rpc.watch : http.events.watch;

        const policy = {
          maxChunks: "unbounded",
          publicationBatchSize: 3,
          publicationMaxWaitMs: 50,
        } as const;

        const queryClient = new QueryClient();
        const publications: unknown[] = [];

        const stop = queryClient.getQueryCache().subscribe((event) => {
          if (
            event.type === "updated" &&
            event.action.type === "success" &&
            event.action.manual === true
          ) {
            publications.push(event.query.state.data);
          }
        });

        try {
          const streamed = yield* Effect.promise(async () => {
            if (adapter === "rpc") {
              const options = rpc.watch.streamedOptions(policy);

              return { options, result: await queryClient.query(options) };
            }

            const options = http.events.watch.streamedOptions(policy);

            return { options, result: await queryClient.query(options) };
          });

          const { options: streamOptions, result } = streamed;
          expect({ result, publications }).toStrictEqual({
            result: [1, 2, 3, 4, 5, 6],
            publications: [[1], [1, 2, 3, 4], [1, 2, 3, 4, 5, 6]],
          });
          expect(streamOptions.queryKey).toStrictEqual(
            leaf.streamedKey(policy)
          );
          expect(
            leaf.streamedKey({
              maxChunks: "unbounded",
              publicationBatchSize: 1,
            })
          ).toStrictEqual(leaf.streamedKey({ maxChunks: "unbounded" }));
          expect(streamOptions.queryKey).not.toStrictEqual(
            leaf.streamedKey({ maxChunks: "unbounded" })
          );

          publications.length = 0;

          const config = {
            live: { coalesceMs: 100 },
          };

          const live = yield* Effect.promise(async () => {
            if (adapter === "rpc") {
              const configured = configureUtils(rpc.watch, config);
              const options = configured.liveOptions();

              return {
                options,
                configuredKey: configured.liveKey(),
                result: await queryClient.query(options),
              };
            }

            const configured = configureUtils(http.events.watch, config);
            const options = configured.liveOptions();

            return {
              options,
              configuredKey: configured.liveKey(),
              result: await queryClient.query(options),
            };
          });

          expect({
            key: live.options.queryKey,
            configuredKey: live.configuredKey,
            defaultCache: queryClient.getQueryData(leaf.liveKey()),
            hasBuilderOption: Object.hasOwn(live.options, "coalesceMs"),
            result: live.result,
            publications,
          }).toStrictEqual({
            key: leaf.liveKey({ coalesceMs: 100 }),
            configuredKey: leaf.liveKey({ coalesceMs: 100 }),
            defaultCache: undefined,
            hasBuilderOption: false,
            result: 6,
            publications: [1, 6],
          });
        } finally {
          stop();
          queryClient.clear();
        }
      })
  );
});

describe.each(["reset", "append", "replace"] as const)(
  "publication refetch mode %s",
  (refetchMode) => {
    it.effect(
      "retains native %s refetch behavior and bounds across publication batches",
      () =>
        Effect.gen(function* preservesBatchedRefetchModes() {
          const rpc = yield* makeWatchUtils(
            () => Stream.make(1, 2, 3, 4, 5),
            ["publication-refetch"]
          );

          const options = rpc.watch.streamedOptions({
            refetchMode,
            maxChunks: 3,
            publicationBatchSize: 2,
          });

          const queryClient = new QueryClient();
          queryClient.setQueryData(options.queryKey, [9]);
          const publications: unknown[] = [];

          const stop = queryClient.getQueryCache().subscribe((event) => {
            if (
              event.type === "updated" &&
              event.action.type === "success" &&
              event.action.manual === true
            ) {
              publications.push(event.query.state.data);
            }
          });

          try {
            expect(
              yield* Effect.promise(
                async () => await queryClient.query(options)
              )
            ).toStrictEqual([3, 4, 5]);
            expect(publications).toStrictEqual(
              refetchMode === "replace"
                ? [[3, 4, 5]]
                : [
                    refetchMode === "append" ? [9, 1] : [1],
                    [1, 2, 3],
                    [3, 4, 5],
                  ]
            );
          } finally {
            stop();
            queryClient.clear();
          }
        })
    );
  }
);

it.effect("flushes a partial batch before propagating a stream failure", () =>
  Effect.gen(function* flushesBeforeStreamFailure() {
    const failure = new Error("disconnected");

    const rpc = yield* makeWatchUtils(
      () => Stream.make(1, 2, 3).pipe(Stream.concat(Stream.die(failure))),
      ["publication-failure"]
    );

    const queryClient = yield* makeQueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const options = rpc.watch.streamedOptions({
      maxChunks: "unbounded",
      publicationBatchSize: 10,
    });

    const error = yield* Effect.promise(
      async () => await captureFailure(queryClient.query(options))
    );

    expect(error).toMatchObject({ _tag: "EffectRpcQueryError" });
    expect(queryClient.getQueryData(options.queryKey)).toStrictEqual([1, 2, 3]);
  })
);

it.effect(
  "publishes the first value of an open batched stream and drops pending values on cancellation",
  () =>
    Effect.gen(function* cancelsBufferedPublications() {
      const buffered = yield* Deferred.make<boolean>();
      const finalized = yield* Deferred.make<boolean>();

      const rpc = yield* makeWatchUtils(
        () =>
          Stream.make(1, 2).pipe(
            Stream.concat(
              Stream.fromEffect(
                Deferred.succeed(buffered, true).pipe(
                  Effect.andThen(Effect.never)
                )
              )
            ),
            Stream.ensuring(Deferred.succeed(finalized, true))
          ),
        ["publication-cancel"]
      );

      const queryClient = new QueryClient();

      const options = rpc.watch.streamedOptions({
        maxChunks: "unbounded",
        publicationBatchSize: 10,
      });

      const observer = new QueryObserver(queryClient, options);
      const stop = observer.subscribe(() => {});

      try {
        yield* Deferred.await(buffered);
        yield* waitForQueryState(
          queryClient,
          () => observer.getCurrentResult().status === "success"
        );
        expect(observer.getCurrentResult()).toMatchObject({
          data: [1],
          fetchStatus: "fetching",
        });
        yield* Effect.promise(async () => {
          await queryClient.cancelQueries(
            { queryKey: options.queryKey },
            { revert: false }
          );
        });
        yield* Deferred.await(finalized);
        expect(queryClient.getQueryData(options.queryKey)).toStrictEqual([1]);
      } finally {
        stop();
        queryClient.clear();
      }
    })
);

it.effect("rejects invalid publication batch sizes during preparation", () =>
  Effect.gen(function* rejectsInvalidBatchSizes() {
    const rpc = yield* makeWatchUtils(
      () => Stream.empty,
      ["publication-validation"]
    );

    for (const publicationBatchSize of [0, -1, 1.5, Infinity, Number.NaN]) {
      expect(() =>
        rpc.watch.streamedOptions({
          maxChunks: "unbounded",
          publicationBatchSize,
        })
      ).toThrow(RangeError);
    }
  })
);

const validationWatch = createRpcQueryUtils(watchGroup, {
  client: makeUnusedRpcClient(watchGroup),
  keyPrefix: ["publication-validation"],
}).watch;

const accepts = (prepare: () => object) => {
  try {
    prepare();

    return true;
  } catch (error) {
    if (error instanceof RangeError) {
      return false;
    }

    throw error;
  }
};

const isPositiveSafeInteger = (value: number) =>
  Number.isSafeInteger(value) && value > 0;

it.prop(
  "accepts publication sizes and deadlines exactly in their documented integer ranges",
  // oxlint-disable-next-line effecttsgo/schema-number
  { value: Schema.Union([Schema.Int, Schema.Number]) },
  ({ value }) => {
    expect({
      publicationBatchSize: accepts(() =>
        validationWatch.streamedOptions({
          maxChunks: "unbounded",
          publicationBatchSize: value,
        })
      ),
      publicationMaxWaitMs: accepts(() =>
        validationWatch.streamedOptions({
          maxChunks: "unbounded",
          publicationMaxWaitMs: value,
        })
      ),
      coalesceMs: accepts(() =>
        validationWatch.liveOptions({ coalesceMs: value })
      ),
    }).toStrictEqual({
      publicationBatchSize: isPositiveSafeInteger(value),
      publicationMaxWaitMs:
        isPositiveSafeInteger(value) && value <= 2_147_483_647,
      coalesceMs: isPositiveSafeInteger(value) && value <= 2_147_483_647,
    });
  }
);

describe("publication deadline keys", () => {
  it("keys a publication deadline only when batches can hold more than one event", () => {
    const rpc = createRpcQueryUtils(watchGroup, {
      client: makeUnusedRpcClient(watchGroup),
      keyPrefix: ["deadline-key"],
    });

    const key = (options: {
      readonly publicationBatchSize?: number;
      readonly publicationMaxWaitMs?: number;
    }) => rpc.watch.streamedKey({ maxChunks: 5, ...options });

    const queryClient = new QueryClient();

    const timed = rpc.watch.streamedOptions({
      maxChunks: 5,
      publicationBatchSize: 1,
      publicationMaxWaitMs: 50,
    });

    queryClient.setQueryData(timed.queryKey, [1]);
    expect({
      single: key({ publicationBatchSize: 1, publicationMaxWaitMs: 50 }),
      defaultSize: key({ publicationMaxWaitMs: 50 }),
      options: timed.queryKey,
      cached: queryClient.getQueryData(rpc.watch.streamedKey({ maxChunks: 5 })),
      matched: queryClient.getQueryCache().findAll(
        rpc.watch.queryFilter({
          view: "streamed",
          maxChunks: 5,
          publicationMaxWaitMs: 50,
        })
      ).length,
      batched:
        hashKey(key({ publicationBatchSize: 2, publicationMaxWaitMs: 50 })) ===
        hashKey(key({ publicationBatchSize: 2 })),
    }).toStrictEqual({
      single: key({}),
      defaultSize: key({}),
      options: key({}),
      cached: [1],
      matched: 1,
      batched: false,
    });
  });
});

it.effect(
  "publishes a quiet RPC batch at its deadline and closes the open stream",
  () =>
    Effect.gen(function* publishesQuietBatch() {
      const finalized = yield* Deferred.make<boolean>();

      const rpc = yield* makeWatchUtils(
        () =>
          Stream.make(1, 2).pipe(
            Stream.concat(Stream.never),
            Stream.ensuring(Deferred.succeed(finalized, true))
          ),
        ["deadline"]
      );

      const options = rpc.watch.streamedOptions({
        maxChunks: "unbounded",
        publicationBatchSize: 10,
        publicationMaxWaitMs: 5,
      });

      expect(options.queryKey).toStrictEqual(
        rpc.watch.streamedKey({
          maxChunks: "unbounded",
          publicationBatchSize: 10,
          publicationMaxWaitMs: 5,
        })
      );
      expect(options.queryKey).not.toStrictEqual(
        rpc.watch.streamedKey({
          maxChunks: "unbounded",
          publicationBatchSize: 10,
        })
      );
      expect(options).not.toHaveProperty("publicationMaxWaitMs");
      const queryClient = new QueryClient();
      const observer = new QueryObserver(queryClient, options);
      const stop = observer.subscribe(() => {});

      try {
        yield* waitForQueryState(
          queryClient,
          () => observer.getCurrentResult().data?.length === 2
        );
        expect(observer.getCurrentResult().data).toStrictEqual([1, 2]);
        yield* Effect.promise(async () => {
          await queryClient.cancelQueries(
            { queryKey: options.queryKey },
            { revert: false }
          );
        });
        yield* Deferred.await(finalized);

        for (const publicationMaxWaitMs of [
          0,
          -1,
          1.5,
          Infinity,
          Number.NaN,
          2_147_483_648,
        ]) {
          expect(() =>
            rpc.watch.streamedOptions({
              maxChunks: "unbounded",
              publicationMaxWaitMs,
            })
          ).toThrow(RangeError);
        }
      } finally {
        stop();
        queryClient.clear();
      }
    })
);
