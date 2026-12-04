import { describe, expect, it } from "@effect/vitest";
import { MutationObserver, QueryClient } from "@tanstack/query-core";
import { Cause, Effect, Layer, Schema, Stream } from "effect";
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http";
import {
  HttpApi,
  HttpApiBuilder,
  HttpApiEndpoint,
  HttpApiGroup,
} from "effect/http-api";
import {
  Rpc,
  RpcClient,
  RpcGroup,
  RpcSerialization,
  RpcServer,
} from "effect/rpc";

import {
  EffectRpcQueryConfigError,
  configureUtils,
  createHttpApiQueryUtils,
  createRpcQueryUtils,
  getExecutionCause,
} from "#effect-api-query";

import { captureFailure } from "./fixtures/async";

const Missing = Schema.TaggedStruct("Missing", { id: Schema.Int });

const User = Schema.Struct({ id: Schema.Int, name: Schema.String });

const usersRpc = RpcGroup.make(
  Rpc.make("users.get", {
    payload: { id: Schema.Int },
    success: User,
    error: Missing,
  }),
  Rpc.make("users.rename", {
    payload: { id: Schema.Int, name: Schema.String },
    success: User,
  }),
  Rpc.make("users.count", {
    success: Schema.Int,
    stream: true,
  })
);

const usersApi = HttpApi.make("users-api").add(
  HttpApiGroup.make("users").add(
    HttpApiEndpoint.get("get", "/users/:id", {
      params: { id: Schema.Int },
      success: User,
    })
  )
);

const rpcHandlers = usersRpc.toLayer({
  "users.get": ({ id }) =>
    id === 404
      ? Effect.fail(Missing.make({ id }))
      : Effect.succeed({ id, name: "Ada" }),
  "users.rename": ({ id, name }) => Effect.succeed({ id, name }),
  "users.count": () => Stream.make(1, 2, 3),
});

const httpHandlers = HttpApiBuilder.group(usersApi, "users", (handlers) =>
  handlers.handle("get", ({ params }) =>
    Effect.succeed({ id: params.id, name: "Grace" })
  )
);

const makeServer = () =>
  HttpRouter.toWebHandler(
    Layer.mergeAll(
      RpcServer.layerHttp({
        group: usersRpc,
        path: "/rpc",
        protocol: "http",
      }).pipe(
        Layer.provide(rpcHandlers),
        Layer.provide(RpcSerialization.layerJson)
      ),
      HttpApiBuilder.layer(usersApi).pipe(Layer.provide(httpHandlers))
    ).pipe(Layer.provide(HttpServer.layerServices)),
    { disableLogger: true }
  );

const fetchLayer = (handler: (request: Request) => Promise<Response>) =>
  FetchHttpClient.layer.pipe(
    Layer.provide(
      Layer.succeed(
        FetchHttpClient.Fetch,
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const response = await handler(new Request(input, init));
          return new Response(await response.arrayBuffer(), response);
        }
      )
    )
  );

const rpcLayer = (handler: (request: Request) => Promise<Response>) =>
  RpcClient.layerProtocolHttp({ url: "http://test.local/rpc" }).pipe(
    Layer.provide([RpcSerialization.layerJson, fetchLayer(handler)])
  );

const unusedLayer = RpcClient.layerProtocolHttp({
  url: "http://test.local/rpc",
}).pipe(Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer]));

describe("Layer-owned utility trees", () => {
  it("runs RPC queries, streams, mutations, and direct calls from a Layer", async () => {
    const server = makeServer();
    const rpc = createRpcQueryUtils(usersRpc, {
      layer: rpcLayer(server.handler),
    });
    const queryClient = new QueryClient();
    try {
      await expect(
        queryClient.query(rpc.users.get.queryOptions({ input: { id: 1 } }))
      ).resolves.toStrictEqual({ id: 1, name: "Ada" });
      await expect(
        queryClient.query(
          rpc.users.count.streamedOptions({ maxChunks: "unbounded" })
        )
      ).resolves.toStrictEqual([1, 2, 3]);
      const rename = new MutationObserver(
        queryClient,
        rpc.users.rename.mutationOptions()
      );
      await expect(
        rename.mutate({ id: 2, name: "Lin" })
      ).resolves.toStrictEqual({
        id: 2,
        name: "Lin",
      });
      await expect(
        Effect.runPromise(rpc.users.get.effect({ input: { id: 3 } }))
      ).resolves.toStrictEqual({ id: 3, name: "Ada" });
      await expect(
        rpc.users.get.call({ input: { id: 4 } })
      ).resolves.toStrictEqual({
        id: 4,
        name: "Ada",
      });
    } finally {
      queryClient.clear();
      await rpc.dispose();
      await server.dispose();
    }
  });

  it("keeps declared RPC failures in the execution error", async () => {
    const server = makeServer();
    const rpc = createRpcQueryUtils(usersRpc, {
      layer: rpcLayer(server.handler),
    });
    const queryClient = new QueryClient();
    try {
      const error = await captureFailure(
        queryClient.query({
          ...rpc.users.get.queryOptions({ input: { id: 404 } }),
          retry: false,
        })
      );
      const cause = getExecutionCause(error);
      expect(cause && Cause.findErrorOption(cause)).toMatchObject({
        value: { _tag: "Missing", id: 404 },
      });
    } finally {
      await rpc.dispose();
      await server.dispose();
    }
  });

  it("builds the Layer on first use and releases it on dispose", async () => {
    const events: string[] = [];
    const server = makeServer();
    const tracked = Layer.effectDiscard(
      Effect.acquireRelease(
        Effect.sync(() => events.push("acquire")),
        () => Effect.sync(() => events.push("release"))
      )
    );
    const rpc = createRpcQueryUtils(usersRpc, {
      layer: Layer.merge(rpcLayer(server.handler), tracked),
    });
    expect(events).toStrictEqual([]);
    await rpc.users.get.call({ input: { id: 1 } });
    await rpc.users.get.call({ input: { id: 2 } });
    expect(events).toStrictEqual(["acquire"]);
    await rpc.dispose();
    await rpc.dispose();
    expect(events).toStrictEqual(["acquire", "release"]);
    await server.dispose();
  });

  it("reports Layer construction failures as execution failures", async () => {
    const server = makeServer();
    const rpc = createRpcQueryUtils(usersRpc, {
      layer: Layer.merge(
        rpcLayer(server.handler),
        Layer.effectDiscard(Effect.fail("unavailable" as const))
      ),
    });
    const error = await captureFailure(
      rpc.users.get.call({ input: { id: 1 } })
    );
    const cause = getExecutionCause(error);
    expect(cause && Cause.findErrorOption(cause)).toMatchObject({
      value: "unavailable",
    });
    await rpc.dispose();
    await server.dispose();
  });

  it("runs HTTP queries from a Layer and base URL", async () => {
    const server = makeServer();
    const http = createHttpApiQueryUtils(usersApi, {
      baseUrl: "http://test.local",
      layer: fetchLayer(server.handler),
    });
    const queryClient = new QueryClient();
    try {
      await expect(
        queryClient.query(
          http.users.get.queryOptions({ input: { params: { id: 7 } } })
        )
      ).resolves.toStrictEqual({ id: 7, name: "Grace" });
      await expect(
        http.users.get.call({ input: { params: { id: 8 } } })
      ).resolves.toStrictEqual({ id: 8, name: "Grace" });
    } finally {
      queryClient.clear();
      await http.dispose();
      await server.dispose();
    }
  });

  it("keeps dispose on configured copies", async () => {
    const rpc = createRpcQueryUtils(usersRpc, { layer: unusedLayer });
    const configured = configureUtils(rpc, { query: { staleTime: 10 } });
    expect(configured.dispose).toBe(rpc.dispose);
    await configured.dispose();
  });

  it("rejects contracts with a top-level dispose path", () => {
    const group = RpcGroup.make(Rpc.make("dispose", { success: Schema.Int }));
    expect(() => createRpcQueryUtils(group, { layer: unusedLayer })).toThrow(
      EffectRpcQueryConfigError
    );
  });

  it("rejects a Layer combined with a ready client", () => {
    expect(() =>
      createRpcQueryUtils(usersRpc, {
        layer: unusedLayer,
        // @ts-expect-error The Layer form owns its client.
        client: {},
      })
    ).toThrow(TypeError);
  });
});
