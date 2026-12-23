import { expect, it } from "@effect/vitest";
import { MutationObserver, QueryClient } from "@tanstack/react-query";
import {
  configureUtils,
  createHttpApiQueryUtils,
  createRpcQueryUtils,
} from "@ueberbrot/effect-api-query";
import { Effect } from "effect";
import { HttpServer } from "effect/http";
import { HttpApiBuilder, HttpApiTest } from "effect/http-api";
import { RpcTest } from "effect/rpc";

import { AppApi } from "./docs-readme-http-contract.ts";
import { AppRpcs } from "./docs-rpc-quick-start-contract.ts";

const rpcHandlers = AppRpcs.toLayer({
  "users.get": ({ id }) => Effect.succeed({ id, name: "Ada" }),
  "users.create": ({ name }) => Effect.succeed({ id: 8, name }),
  "orders.list": () => Effect.succeed([{ id: 1, total: 20 }]),
});

it.effect("marks the user as stale after a create", () =>
  Effect.gen(function* () {
    const client = yield* RpcTest.makeClient(AppRpcs, { flatten: true });
    const rpc = createRpcQueryUtils(AppRpcs, { client });
    const createUser = configureUtils(rpc.users.create, {
      mutation: { invalidates: [rpc.users.get] },
    });

    const queryClient = new QueryClient();
    const options = rpc.users.get.queryOptions({ input: { id: 7 } });
    const user = yield* Effect.promise(() => queryClient.query(options));
    expect(user.name).toBe("Ada");

    const mutation = new MutationObserver(
      queryClient,
      createUser.mutationOptions()
    );
    yield* Effect.promise(() => mutation.mutate({ name: "Grace" }));

    expect(queryClient.getQueryState(options.queryKey)?.isInvalidated).toBe(
      true
    );
  }).pipe(Effect.provide(rpcHandlers))
);

const usersHandlers = HttpApiBuilder.group(AppApi, "users", (users) =>
  users.handle("get", ({ params }) =>
    Effect.succeed({ id: params.id, name: "Ada" })
  )
);

it.effect("reads a user", () =>
  Effect.gen(function* () {
    const client = yield* HttpApiTest.groups(AppApi, ["users"]);
    const http = createHttpApiQueryUtils(AppApi, { client });

    const queryClient = new QueryClient();
    const user = yield* Effect.promise(() =>
      queryClient.query(
        http.users.get.queryOptions({ input: { params: { id: 7 } } })
      )
    );

    expect(user).toStrictEqual({ id: 7, name: "Ada" });
  }).pipe(Effect.provide([usersHandlers, HttpServer.layerServices]))
);
