import { expect, it } from "@effect/vitest";
import { QueryClient, QueryObserver } from "@tanstack/query-core";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { configureUtils, createRpcQueryUtils } from "#effect-api-query";

import {
  makeRpcTestClient,
  makeWatchUtils,
  watchGroup,
} from "../fixtures/effect-rpc";
import { waitForQueryState } from "../fixtures/query-cache";
import { recordPublications } from "../fixtures/stream-publications";

it.effect(
  "batches publications while preserving ordered elements and immutable histories",
  () =>
    Effect.gen(function* batchesOrderedPublications() {
      const { watch: leaf } = yield* makeWatchUtils(
        () => Stream.make(1, 2, 3, 4, 5, 6),
        ["publication"]
      );

      const policy = {
        maxChunks: "unbounded",
        publicationBatchSize: 3,
        publicationMaxWaitMs: 50,
      } as const;

      const queryClient = new QueryClient();
      const { publications, stop } = recordPublications(queryClient);

      try {
        const streamed = leaf.streamedOptions(policy);

        const result = yield* Effect.promise(
          async () => await queryClient.query(streamed)
        );

        expect({ result, publications }).toStrictEqual({
          result: [1, 2, 3, 4, 5, 6],
          publications: [[1], [1, 2, 3, 4], [1, 2, 3, 4, 5, 6]],
        });
        expect(streamed.queryKey).toStrictEqual(leaf.streamedKey(policy));
        expect(
          leaf.streamedKey({ maxChunks: "unbounded", publicationBatchSize: 1 })
        ).toStrictEqual(leaf.streamedKey({ maxChunks: "unbounded" }));
        expect(streamed.queryKey).not.toStrictEqual(
          leaf.streamedKey({ maxChunks: "unbounded" })
        );

        publications.length = 0;

        const configured = configureUtils(leaf, { live: { coalesceMs: 100 } });
        const live = configured.liveOptions();

        const latest = yield* Effect.promise(
          async () => await queryClient.query(live)
        );

        expect({
          key: live.queryKey,
          configuredKey: configured.liveKey(),
          defaultCache: queryClient.getQueryData(leaf.liveKey()),
          hasBuilderOption: Object.hasOwn(live, "coalesceMs"),
          result: latest,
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

it.effect(
  "publishes a quiet RPC batch at its deadline and closes the open stream",
  () =>
    Effect.gen(function* publishesQuietBatch() {
      const waiting = yield* Deferred.make<boolean>();
      const finalized = yield* Deferred.make<boolean>();

      const client = yield* makeRpcTestClient(watchGroup, {
        watch: () =>
          Stream.make(1, 2).pipe(
            Stream.concat(
              Stream.fromEffect(
                Deferred.succeed(waiting, true).pipe(
                  Effect.andThen(Effect.never)
                )
              )
            ),
            Stream.ensuring(Deferred.succeed(finalized, true))
          ),
      });

      const runPromiseExit = Effect.runPromiseExitWith(yield* Effect.context());

      const rpc = createRpcQueryUtils(watchGroup, {
        client,
        keyPrefix: ["test-clock-deadline"],
        runtime: runPromiseExit,
      });

      const options = rpc.watch.streamedOptions({
        maxChunks: "unbounded",
        publicationBatchSize: 10,
        publicationMaxWaitMs: 50,
      });

      expect(options).not.toHaveProperty("publicationMaxWaitMs");
      const queryClient = new QueryClient();
      const observer = new QueryObserver(queryClient, options);
      const stop = observer.subscribe(() => {});

      try {
        yield* Deferred.await(waiting);
        yield* TestClock.adjust(49);
        expect(queryClient.getQueryData(options.queryKey)).toStrictEqual([1]);

        yield* TestClock.adjust(1);
        expect(queryClient.getQueryData(options.queryKey)).toStrictEqual([
          1, 2,
        ]);

        yield* Effect.promise(async () => {
          await queryClient.cancelQueries(
            { queryKey: options.queryKey },
            { revert: false }
          );
        });
        yield* Deferred.await(finalized);
      } finally {
        stop();
        queryClient.clear();
      }
    })
);
