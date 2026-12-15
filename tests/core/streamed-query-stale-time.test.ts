import { describe, expect, it } from "@effect/vitest";
import { QueryClient, QueryObserver } from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { createRpcQueryUtils } from "#effect-api-query";

import { makeRpcTestClient } from "../fixtures/effect-rpc";
import { waitForQueryState } from "../fixtures/query-cache";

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
        Effect.gen(function* subscribe() {
          const subscription = yield* PubSub.subscribe(events);
          state.connections += 1;

          return Stream.fromSubscription(subscription);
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

  const connected = (count: number) =>
    Effect.sleep("1 millis").pipe(
      Effect.repeat({
        until: () =>
          state.connections === count &&
          query()?.state.fetchStatus === "fetching",
      }),
      Effect.timeoutOrElse({
        duration: "5 seconds",
        orElse: () =>
          Effect.fail(
            new Cause.TimeoutError(
              `${view} view did not open connection ${count} within 5 seconds`
            )
          ),
      })
    );

  const publish = Effect.fnUntraced(function* publish(value: number) {
    yield* PubSub.publish(events, value);
    yield* waitForQueryState(queryClient, () => {
      const data = query()?.state.data;

      return Array.isArray(data) ? data.includes(value) : data === value;
    }).pipe(
      Effect.mapError(
        () =>
          new Cause.TimeoutError(
            `${view} view did not receive ${value} within 5 seconds`
          )
      )
    );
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

  if (query()?.state.fetchStatus === "fetching") {
    yield* connected(2);
    yield* publish(3);
  }

  const result = {
    reconnected: state.connections === 2,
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

  it.live("reconnects a remounted streamed view by default", () =>
    Effect.gen(function* streamedDefault() {
      expect(yield* remount("streamed", 0)).toStrictEqual({
        reconnected: true,
        fetchStatus: "fetching",
        data: [3],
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
