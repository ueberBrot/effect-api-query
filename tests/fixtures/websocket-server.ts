import { createServer } from "node:http";

import { NodeHttpServer } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import type { Stream } from "effect";
import { RpcSerialization, RpcServer } from "effect/rpc";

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
