import { expect, it } from "@effect/vitest";
import { QueryClient, QueryObserver } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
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

it.live("keeps a remounted live view disconnected within staleTime", () =>
  Effect.gen(function* liveStale() {
    let connections = 0;

    const client = yield* makeRpcTestClient(group, {
      "users.watch": () => {
        connections += 1;

        return Stream.succeed(connections).pipe(Stream.concat(Stream.never));
      },
    });

    const options = createRpcQueryUtils(group, {
      client,
    }).users.watch.liveOptions({ staleTime: 60_000 });

    const queryClient = new QueryClient();
    const observer = new QueryObserver(queryClient, options);
    const unmount = observer.subscribe(() => {});

    yield* waitForQueryState(
      queryClient,
      () => observer.getCurrentResult().data === 1
    );
    unmount();
    yield* waitForQueryState(
      queryClient,
      () => queryClient.getQueryState(options.queryKey)?.fetchStatus === "idle"
    );

    const unmountAgain = observer.subscribe(() => {});

    try {
      expect({
        connections,
        fetchStatus: observer.getCurrentResult().fetchStatus,
        data: observer.getCurrentResult().data,
      }).toStrictEqual({ connections: 1, fetchStatus: "idle", data: 1 });
    } finally {
      unmountAgain();
      queryClient.clear();
    }
  })
);
