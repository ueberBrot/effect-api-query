import { QueryClient } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Socket from "effect/socket/Socket";

import { createRpcQueryUtils } from "#effect-api-query";

export const socketGroup = RpcGroup.make(
  Rpc.make("values.read", { payload: { id: Schema.Int }, success: Schema.Int }),
  Rpc.make("values.watch", {
    payload: { channel: Schema.String },
    success: Schema.Int,
    stream: true,
  })
);

export const makeSocketQueryClient = Effect.fnUntraced(
  function* makeSocketQueryClient(clientScope: Scope.Scope) {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    yield* Scope.addFinalizer(
      clientScope,
      Effect.promise(async () => {
        await queryClient.cancelQueries();
        queryClient.clear();
      })
    );

    return queryClient;
  }
);

export const acquireSocketQueries = Effect.fn("acquireSocketQueries")(
  function* acquireSocketQueries(url: string, owner: string) {
    const clientScope = yield* Scope.fork(yield* Effect.scope, "sequential");

    const socket = yield* Socket.makeWebSocket(url).pipe(
      Scope.provide(clientScope)
    );

    const protocol = yield* Layer.buildWithScope(
      RpcClient.layerProtocolSocket().pipe(
        Layer.provide(RpcSerialization.layerJson),
        Layer.provide(Layer.succeed(Socket.Socket, socket))
      ),
      clientScope
    );

    const client = yield* RpcClient.make(socketGroup, { flatten: true }).pipe(
      Effect.provide(protocol),
      Scope.provide(clientScope)
    );

    const queryClient = yield* makeSocketQueryClient(clientScope);

    const rpc = createRpcQueryUtils(socketGroup, {
      client,
      keyPrefix: ["socket", owner],
    });

    return {
      client,
      rpc,
      queryClient,
      dispose: Scope.close(clientScope, Exit.void),
    };
  }
);
