import { it, expect } from "@effect/vitest";
import { QueryClient, QueryObserver } from "@tanstack/query-core";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { createRpcQueryUtils } from "#effect-api-query";

import { makeRpcTestClient, watchGroup } from "../fixtures/effect-rpc";
import { recordPublications } from "../fixtures/stream-publications";

it.effect(
  "publishes the latest pending snapshot at its deadline and drops a pending snapshot on cancellation",
  () =>
    Effect.gen(function* publishesLatestSnapshot() {
      const queue = yield* Queue.unbounded<number>();
      const finalized = yield* Deferred.make<boolean>();

      const client = yield* makeRpcTestClient(watchGroup, {
        watch: () =>
          Stream.fromQueue(queue).pipe(
            Stream.ensuring(Deferred.succeed(finalized, true))
          ),
      });

      const runPromiseExit = Effect.runPromiseExitWith(yield* Effect.context());

      const rpc = createRpcQueryUtils(watchGroup, {
        client,
        keyPrefix: ["test-clock-live"],
        runtime: runPromiseExit,
      });

      const options = rpc.watch.liveOptions({ coalesceMs: 20 });
      const queryClient = new QueryClient();
      const observer = new QueryObserver(queryClient, options);
      const stop = observer.subscribe(() => {});

      try {
        yield* Queue.offer(queue, 1);
        yield* TestClock.adjust(0);
        expect(queryClient.getQueryData(options.queryKey)).toBe(1);

        yield* Queue.offer(queue, 2);
        yield* TestClock.adjust(19);
        expect(queryClient.getQueryData(options.queryKey)).toBe(1);

        yield* Queue.offer(queue, 3);
        yield* TestClock.adjust(1);
        expect(queryClient.getQueryData(options.queryKey)).toBe(3);

        yield* Queue.offer(queue, 4);
        yield* TestClock.adjust(10);
        yield* Effect.promise(async () => {
          await queryClient.cancelQueries(
            { queryKey: options.queryKey },
            { revert: false }
          );
        });
        yield* Deferred.await(finalized);
        yield* TestClock.adjust(50);
        expect(queryClient.getQueryData(options.queryKey)).toBe(3);
      } finally {
        stop();
        queryClient.clear();
      }
    })
);

it.effect(
  "publishes a normalized final snapshot and starts fresh on every live refetch",
  () =>
    Effect.gen(function* preservesTerminalSemantics() {
      const group = RpcGroup.make(
        Rpc.make("watch", { success: Schema.Unknown, stream: true })
      );

      let attempt = 0;

      const client = yield* makeRpcTestClient(group, {
        watch: () => {
          attempt += 1;

          return Stream.fromIterable<unknown>([attempt, 2, undefined]);
        },
      });

      const leaf = createRpcQueryUtils(group, {
        client,
        keyPrefix: ["terminal"],
      }).watch;

      const queryClient = new QueryClient();
      const options = leaf.liveOptions({ coalesceMs: 100 });

      const { publications: writes, stop } = recordPublications(queryClient);

      try {
        for (const expectedFirst of [1, 2]) {
          expect(
            yield* Effect.promise(async () => await queryClient.query(options))
          ).toBeNull();
          expect(writes.splice(0)).toStrictEqual([expectedFirst, null]);
          expect(queryClient.getQueryData(options.queryKey)).toBeNull();
        }
      } finally {
        stop();
        queryClient.clear();
      }
    })
);
