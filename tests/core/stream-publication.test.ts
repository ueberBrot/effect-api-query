import { expect, it } from "@effect/vitest";
import { QueryClient, QueryObserver } from "@tanstack/query-core";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { makeWatchUtils } from "../fixtures/effect-rpc";

it.effect(
  "publishes a quiet RPC batch at its deadline and closes the open stream",
  () =>
    Effect.gen(function* publishesQuietBatch() {
      const waiting = yield* Deferred.make<boolean>();
      const finalized = yield* Deferred.make<boolean>();

      const rpc = yield* makeWatchUtils(
        () =>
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
        ["test-clock-deadline"],
        Effect.runPromiseExitWith(yield* Effect.context())
      );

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
