import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as Rpc from "effect/rpc/Rpc";
import * as RpcClient from "effect/rpc/RpcClient";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import type * as RpcMessage from "effect/rpc/RpcMessage";
import * as RpcServer from "effect/rpc/RpcServer";
import type * as Scope from "effect/Scope";

export const makeServerLocalRpcClient = Effect.fnUntraced(function* <
  Rpcs extends Rpc.Any,
>(group: RpcGroup.RpcGroup<Rpcs>) {
  const serverContext = yield* Effect.context<
    Rpc.ToHandler<Rpcs> | Rpc.Middleware<Rpcs> | Scope.Scope
  >();

  const reply =
    yield* Deferred.make<
      (message: RpcMessage.FromServer<Rpcs>) => Effect.Effect<void>
    >();

  const server = yield* RpcServer.makeNoSerialization(group, {
    disableFatalDefects: true,
    onFromServer: (response) =>
      Deferred.await(reply).pipe(Effect.flatMap((write) => write(response))),
  });

  const { client, write } = yield* RpcClient.makeNoSerialization(group, {
    supportsAck: true,
    onFromClient: ({ message }) =>
      Effect.provideContext(server.write(0, message), serverContext),
  });

  yield* Deferred.succeed(reply, write);

  return client;
});
