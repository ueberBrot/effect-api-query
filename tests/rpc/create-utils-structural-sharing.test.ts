import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { configureUtils, createRpcQueryUtils } from "#effect-api-query";

import { makeRpcTestClient } from "../fixtures/effect-rpc";
import { makeQueryClient } from "../fixtures/query-cache";
import {
  Reading,
  shareSnapshot,
  Snapshot,
} from "../types/docs-structural-sharing";

const snapshot = (order: readonly ("temperature" | "humidity")[]) => ({
  revision: 1,
  readings: [1, 2].map(
    (id) =>
      new Reading({
        id,
        observedAt: new Date("2026-01-01T00:00:00.000Z"),
        values: new Map(order.map((name) => [name, 20])),
        labels: new Set(["indoor", "calibrated"]),
        note: Option.some("calibrated"),
      })
  ),
});

it.effect("applies a custom comparison that ignores the order of a Map", () =>
  Effect.gen(function* shareReorderedMaps() {
    let next = snapshot(["temperature", "humidity"]);
    const group = RpcGroup.make(Rpc.make("read", { success: Snapshot }));

    const client = yield* makeRpcTestClient(group, {
      read: () => Effect.sync(() => next),
    });

    const rpc = configureUtils(
      createRpcQueryUtils(group, { client, keyPrefix: ["sharing"] }),
      { paths: { read: { query: { structuralSharing: shareSnapshot } } } }
    );

    const queryClient = yield* makeQueryClient();
    const options = rpc.read.queryOptions();

    const first = yield* Effect.promise(
      async () => await queryClient.query(options)
    );

    next = snapshot(["humidity", "temperature"]);
    yield* Effect.promise(async () => await queryClient.query(options));
    expect(queryClient.getQueryData(options.queryKey)).toBe(first);

    next = { ...next, revision: 2 };
    yield* Effect.promise(async () => await queryClient.query(options));
    expect(queryClient.getQueryData(options.queryKey)?.revision).toBe(2);
  })
);

it.effect("shares equal records by default and honors a local override", () =>
  Effect.gen(function* overrideDefaultSharing() {
    const group = RpcGroup.make(Rpc.make("read", { success: Snapshot }));

    const client = yield* makeRpcTestClient(group, {
      read: () => Effect.sync(() => snapshot(["temperature", "humidity"])),
    });

    const rpc = createRpcQueryUtils(group, {
      client,
      keyPrefix: ["sharing-defaults"],
    });

    const configured = configureUtils(rpc.read, {
      query: { structuralSharing: shareSnapshot },
    });

    const queryClient = yield* makeQueryClient();

    const first = yield* Effect.promise(
      async () => await queryClient.query(rpc.read.queryOptions())
    );

    yield* Effect.promise(
      async () => await queryClient.query(rpc.read.queryOptions())
    );
    expect(queryClient.getQueryData(rpc.read.queryKey())).toBe(first);
    yield* Effect.promise(
      async () =>
        await queryClient.query(
          configured.queryOptions({ structuralSharing: false })
        )
    );
    expect(queryClient.getQueryData(rpc.read.queryKey())?.readings[0]).not.toBe(
      first.readings[0]
    );
  })
);
