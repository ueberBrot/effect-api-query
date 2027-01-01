import { MutationObserver } from "@tanstack/query-core";
import type { QueryKey } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { createRpcQueryUtils } from "#effect-api-query";

import { makeRpcTestClient } from "./effect-rpc";
import { makeQueryClient } from "./query-cache";

const User = Schema.Struct({ id: Schema.Int, name: Schema.String });

const group = RpcGroup.make(
  Rpc.make("users.get", { payload: { id: Schema.Int }, success: User }),
  Rpc.make("users.watch", { success: User, stream: true }),
  Rpc.make("users.rename", {
    payload: { id: Schema.Int, name: Schema.String },
    success: User,
    error: Schema.Literal("name-taken"),
  }),
  Rpc.make("audit.list", { success: Schema.Array(Schema.String) })
);

export const rename = { id: 1, name: "Lovelace" };

export const makeMutationApp = Effect.fnUntraced(function* makeMutationApp() {
  let requests = 0;
  let opened = 0;
  let closed = 0;

  const client = yield* makeRpcTestClient(group, {
    "users.get": ({ id }) => Effect.succeed({ id, name: "Ada" }),
    "users.watch": () =>
      Stream.suspend(() => {
        opened += 1;

        return Stream.concat(
          Stream.succeed({ id: opened, name: "Ada" }),
          Stream.never
        ).pipe(
          Stream.ensuring(
            Effect.sync(() => {
              closed += 1;
            })
          )
        );
      }),
    "users.rename": ({ id, name }) =>
      Effect.suspend(() => {
        requests += 1;

        return name === "taken"
          ? Effect.fail("name-taken" as const)
          : Effect.succeed({ id, name });
      }),
    "audit.list": () => Effect.succeed([]),
  });

  const rpc = createRpcQueryUtils(group, { client });

  const queryClient = yield* makeQueryClient({
    defaultOptions: { queries: { gcTime: Infinity } },
  });

  const first = rpc.users.get.queryKey({ input: { id: 1 } });
  const second = rpc.users.get.queryKey({ input: { id: 2 } });
  const audit = rpc.audit.list.queryKey();
  queryClient.setQueryData(first, { id: 1, name: "Ada" });
  queryClient.setQueryData(second, { id: 2, name: "Grace" });
  queryClient.setQueryData(audit, []);

  const invalidated = (others: Readonly<Record<string, QueryKey>> = {}) =>
    Object.entries({ first, second, audit, ...others })
      .filter(
        ([, key]) => queryClient.getQueryState(key)?.isInvalidated === true
      )
      .map(([name]) => name);

  const observeRename = (
    leaf: typeof rpc.users.rename,
    callbacks?: Pick<ReturnType<typeof leaf.mutationOptions>, "onSuccess">
  ) =>
    new MutationObserver(queryClient, {
      ...leaf.mutationOptions(),
      ...callbacks,
    });

  const mutate = (leaf: typeof rpc.users.rename, input = rename) =>
    Effect.promise(async () => await observeRename(leaf).mutate(input));

  return {
    invalidated,
    requests: () => requests,
    connections: () => ({ opened, closed }),
    queryClient,
    rpc,
    observeRename,
    mutate,
    first,
    second,
    audit,
    other: createRpcQueryUtils(group, { client, keyPrefix: ["elsewhere"] }),
  };
});
