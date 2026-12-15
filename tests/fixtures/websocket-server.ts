import { createServer } from "node:http";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as RpcServer from "effect/rpc/RpcServer";
import type * as Stream from "effect/Stream";

import { socketGroup } from "./socket-client.ts";

export const serveSocketGroup = Effect.fn("serveSocketGroup")(
  function* serveSocketGroup(handlers: {
    readonly "values.read": (input: {
      readonly id: number;
    }) => Effect.Effect<number>;
    readonly "values.watch": (input: {
      readonly channel: string;
    }) => Stream.Stream<number>;
  }) {
    const server = yield* NodeHttpServer.make(createServer, {
      host: "127.0.0.1",
      port: 0,
      disablePreemptiveShutdown: true,
    });

    if (server.address._tag === "UnixPathAddress") {
      return yield* Effect.die(new Error("Expected TCP address"));
    }

    const app = yield* RpcServer.toHttpEffectWebsocket(socketGroup).pipe(
      Effect.provide(
        Layer.merge(socketGroup.toLayer(handlers), RpcSerialization.layerJson)
      )
    );

    yield* server.serve(app);

    return `ws://127.0.0.1:${String(server.address.port)}/rpc`;
  }
);
