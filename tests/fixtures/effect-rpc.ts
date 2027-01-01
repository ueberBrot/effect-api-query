import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import type * as RpcClient from "effect/rpc/RpcClient";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { createRpcQueryUtils } from "#effect-api-query";
import type { KeyPrefix, RunPromiseExit } from "#effect-api-query";

export const GetUser = Rpc.make("users.get", {
  payload: {
    id: Schema.Finite,
    locale: Schema.String.pipe(
      Schema.optionalKey,
      Schema.withConstructorDefault(Effect.succeed("en"))
    ),
  },
  success: Schema.Struct({
    id: Schema.Finite,
    locale: Schema.String,
    name: Schema.String,
  }),
  error: Schema.Literal("not-found"),
});

const Ping = Rpc.make("health.ping", { success: Schema.Void });

const Fail = Rpc.make("diagnostics.fail", {
  success: Schema.String,
  error: Schema.Literal("declared-failure"),
});

const Watch = Rpc.make("events.watch", {
  success: Schema.String,
  stream: true,
});

export const group = RpcGroup.make(GetUser, Ping, Fail, Watch);

const handlers = group.of({
  "diagnostics.fail": () => Effect.fail("declared-failure" as const),
  "events.watch": () => Stream.empty,
  "health.ping": () => Effect.void,
  "users.get": (payload) =>
    Effect.succeed({
      id: payload.id,
      locale: payload.locale ?? "en",
      name: "Ada",
    }),
});

export const makeRpcTestClient = Effect.fn("TestRpc.makeRpcTestClient")(
  function* makeRpcTestClient<
    Rpcs extends Rpc.Any,
    const Handlers extends RpcGroup.HandlersFrom<Rpcs>,
  >(rpcGroup: RpcGroup.RpcGroup<Rpcs>, rpcHandlers: Handlers) {
    return yield* RpcTest.makeClient(rpcGroup, { flatten: true }).pipe(
      Effect.provide(rpcGroup.toLayer(rpcHandlers))
    );
  }
);

export const recordRpcClient = <Rpcs extends Rpc.Any>(
  ready: RpcClient.RpcClient.Flat<Rpcs>
) => {
  const requests: unknown[] = [];
  const payloads: unknown[] = [];

  const client: typeof ready = (tag, payload, options) => {
    requests.push(options);
    payloads.push(payload);

    return ready(tag, payload, options);
  };

  return { client, requests, payloads };
};

export const makeObjectRpcTestClient = Effect.fn(
  "TestRpc.makeObjectRpcTestClient"
)(function* makeObjectRpcTestClient<
  Rpcs extends Rpc.Any,
  const Handlers extends RpcGroup.HandlersFrom<Rpcs>,
>(rpcGroup: RpcGroup.RpcGroup<Rpcs>, rpcHandlers: Handlers) {
  return yield* RpcTest.makeClient(rpcGroup).pipe(
    Effect.provide(rpcGroup.toLayer(rpcHandlers))
  );
});

export type GroupHandlers = {
  readonly [
    Current in RpcGroup.Rpcs<typeof group> as Current["_tag"]
  ]: Rpc.ToHandlerFn<Current, never>;
};

export const makeClient = (overrides: Partial<GroupHandlers> = {}) =>
  makeRpcTestClient(group, { ...handlers, ...overrides });

export const makeObjectClient = (overrides: Partial<GroupHandlers> = {}) =>
  makeObjectRpcTestClient(group, { ...handlers, ...overrides });

export const looseContract = RpcGroup.make(
  Rpc.make("read", { payload: Schema.Unknown, success: Schema.String }),
  Rpc.make("watch", {
    payload: Schema.Unknown,
    success: Schema.String,
    stream: true,
  })
);

export const watchGroup = RpcGroup.make(
  Rpc.make("watch", { success: Schema.Int, stream: true })
);

const optionalWatchGroup = RpcGroup.make(
  Rpc.make("watch", { success: Schema.UndefinedOr(Schema.Int), stream: true })
);

export const makeOptionalWatch = Effect.fnUntraced(function* makeOptionalWatch(
  watch: () => Stream.Stream<number | undefined>
) {
  const client = yield* makeRpcTestClient(optionalWatchGroup, { watch });

  return createRpcQueryUtils(optionalWatchGroup, { client }).watch;
});

export const makeWatchUtils = Effect.fnUntraced(function* makeWatchUtils(
  watch: () => Stream.Stream<number>,
  keyPrefix: KeyPrefix,
  runtime: RunPromiseExit = Effect.runPromiseExit
) {
  const client = yield* makeRpcTestClient(watchGroup, { watch });

  return createRpcQueryUtils(watchGroup, { client, keyPrefix, runtime });
});

export const makeUnusedRpcClient =
  <Group extends RpcGroup.Any>(
    _group: Group
  ): RpcClient.RpcClient.Flat<RpcGroup.Rpcs<Group>> =>
  () => {
    throw new Error("Key preparation tests must not execute RPCs");
  };
