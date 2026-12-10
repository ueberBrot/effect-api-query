import { describe, expect, it } from "@effect/vitest";
import { QueryClient, QueryObserver } from "@tanstack/query-core";
import { Effect, Exit, PubSub, Schema, Stream } from "effect";
import type { Duration } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

import { createRpcQueryUtils } from "#effect-api-query";

import { makeRpcTestClient } from "./fixtures/effect-rpc";
import { waitForQueryState } from "./fixtures/query-cache";

const group = RpcGroup.make(
  Rpc.make("users.watch", { success: Schema.Int, stream: true })
);

const remount = Effect.fnUntraced(function* remount(
  view: "live" | "streamed",
  staleTime: number
) {
  const events = yield* PubSub.unbounded<number>();
  const state = { connections: 0 };
  const client = yield* makeRpcTestClient(group, {
    "users.watch": () =>
      Stream.unwrap(
        Effect.sync(() => {
          state.connections += 1;
          return Stream.fromPubSub(events);
        })
      ),
  });
  const runtime = Effect.runPromiseExitWith(yield* Effect.context());
  const leaf = createRpcQueryUtils(group, { client, runtime }).users.watch;
  const queryClient = new QueryClient();
  const mount = () =>
    view === "live"
      ? new QueryObserver(queryClient, {
          ...leaf.liveOptions(),
          staleTime,
        }).subscribe(() => {})
      : new QueryObserver(queryClient, {
          ...leaf.streamedOptions({ maxChunks: "unbounded" }),
          staleTime,
        }).subscribe(() => {});
  const query = () =>
    queryClient.getQueryCache().find({ queryKey: leaf.key(), exact: false });
  const connected = (count: number, within: Duration.Input = "2 seconds") =>
    Effect.sleep("1 millis").pipe(
      Effect.repeat({
        until: () =>
          state.connections === count &&
          query()?.state.fetchStatus === "fetching",
      }),
      Effect.timeout(within)
    );
  const publish = Effect.fnUntraced(function* publish(value: number) {
    yield* Effect.yieldNow;
    yield* PubSub.publish(events, value);
    yield* waitForQueryState(queryClient, () => {
      const data = query()?.state.data;
      return Array.isArray(data) ? data.includes(value) : data === value;
    }).pipe(Effect.ignore);
  });

  const unmount = mount();
  yield* connected(1);
  yield* publish(1);
  unmount();
  yield* waitForQueryState(
    queryClient,
    () => query()?.state.fetchStatus === "idle"
  );
  yield* PubSub.publish(events, 2);

  const unmountAgain = mount();
  const reconnected = Exit.isSuccess(
    yield* Effect.exit(connected(2, "200 millis"))
  );
  yield* publish(3).pipe(Effect.timeout("50 millis"), Effect.ignore);
  const result = {
    reconnected,
    fetchStatus: query()?.state.fetchStatus,
    data: query()?.state.data,
  };
  unmountAgain();
  queryClient.clear();
  return result;
});

describe("staleTime on stream views", () => {
  it.live("reconnects a remounted live view by default", () =>
    Effect.gen(function* liveDefault() {
      expect(yield* remount("live", 0)).toStrictEqual({
        reconnected: true,
        fetchStatus: "fetching",
        data: 3,
      });
    })
  );

  it.live("keeps a remounted live view disconnected within staleTime", () =>
    Effect.gen(function* liveStale() {
      expect(yield* remount("live", 60_000)).toStrictEqual({
        reconnected: false,
        fetchStatus: "idle",
        data: 1,
      });
    })
  );

  it.live("keeps a remounted streamed view disconnected within staleTime", () =>
    Effect.gen(function* streamedStale() {
      expect(yield* remount("streamed", 60_000)).toStrictEqual({
        reconnected: false,
        fetchStatus: "idle",
        data: [1],
      });
    })
  );
});
