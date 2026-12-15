import { describe, expect, it } from "@effect/vitest";
import { MutationObserver, QueryClient } from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  EffectHttpApiQueryConfigError,
  EffectRpcQueryConfigError,
  configureUtils,
  createHttpApiQueryUtils,
  createRpcQueryUtils,
  getExecutionCause,
} from "#effect-api-query";
import { acquireQueryOwner } from "#effect-api-query/advanced";

import { captureFailure, dieDefect } from "../fixtures/async";
import { fetchLayer, serveRpc } from "../fixtures/in-process-server";
import { AccountApi, Auth } from "../types/docs-account-contract.ts";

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
  serveRpc(usersRpc, rpcHandlers, {
    routes: HttpApiBuilder.layer(usersApi).pipe(Layer.provide(httpHandlers)),
  });

const unusedLayer = RpcClient.layerProtocolHttp({
  url: "http://test.local/rpc",
}).pipe(Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer]));

describe("Layer-owned utility trees", () => {
  it("runs RPC queries, streams, mutations, and direct calls from a Layer", async () => {
    await using server = makeServer();

    const rpc = createRpcQueryUtils(usersRpc, {
      layer: server.rpc,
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
    }
  });

  it("keeps declared RPC failures in the execution error", async () => {
    await using server = makeServer();

    const rpc = createRpcQueryUtils(usersRpc, {
      layer: server.rpc,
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
    }
  });

  it("builds the Layer on first use and releases it on dispose", async () => {
    const events: string[] = [];
    await using server = makeServer();

    const tracked = Layer.effectDiscard(
      Effect.acquireRelease(
        Effect.sync(() => events.push("acquire")),
        () => Effect.sync(() => events.push("release"))
      )
    );

    const rpc = createRpcQueryUtils(usersRpc, {
      layer: Layer.merge(server.rpc, tracked),
    });

    expect(events).toStrictEqual([]);
    await rpc.users.get.call({ input: { id: 1 } });
    await rpc.users.get.call({ input: { id: 2 } });
    expect(events).toStrictEqual(["acquire"]);
    const first = rpc.dispose();
    const second = rpc.dispose();
    await Promise.all([first, second]);
    await rpc.dispose();
    expect(events).toStrictEqual(["acquire", "release"]);
  });

  it("reports Layer construction failures as execution failures", async () => {
    await using server = makeServer();

    const rpc = createRpcQueryUtils(usersRpc, {
      layer: Layer.merge(
        server.rpc,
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
  });

  it("runs HTTP queries from a Layer and base URL", async () => {
    await using server = makeServer();

    const http = createHttpApiQueryUtils(usersApi, {
      baseUrl: "http://test.local",
      layer: server.http,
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
    }
  });

  it("sends declared security credentials from layerClientSecurity", async () => {
    const authorization: (string | null)[] = [];

    const http = createHttpApiQueryUtils(AccountApi, {
      baseUrl: "http://test.local",
      layer: Layer.merge(
        fetchLayer(async (request) => {
          authorization.push(request.headers.get("authorization"));

          return await Promise.resolve(Response.json({ name: "Ada" }));
        }),
        HttpApiMiddleware.layerClientSecurity(
          Auth,
          "bearer",
          Effect.succeed(Redacted.make("token-1"))
        )
      ),
    });

    try {
      await expect(http.me.get.call()).resolves.toStrictEqual({ name: "Ada" });
      expect(authorization).toStrictEqual(["Bearer token-1"]);
    } finally {
      await http.dispose();
    }
  });

  it("keeps dispose on configured copies", async () => {
    const rpc = createRpcQueryUtils(usersRpc, { layer: unusedLayer });
    const configured = configureUtils(rpc, { query: { staleTime: 10 } });
    expect(configured.dispose).toBe(rpc.dispose);
    await configured.dispose();
  });

  it("disposes a tree when an await using scope exits", async () => {
    const events: string[] = [];
    await using server = makeServer();

    const tracked = Layer.effectDiscard(
      Effect.acquireRelease(
        Effect.sync(() => events.push("acquire")),
        () => Effect.sync(() => events.push("release"))
      )
    );

    const read = async () => {
      await using rpc = createRpcQueryUtils(usersRpc, {
        layer: Layer.merge(server.rpc, tracked),
      });

      await using configured = configureUtils(rpc, {
        query: { staleTime: 10 },
      });

      return await configured.users.get.call({ input: { id: 1 } });
    };

    await expect(read()).resolves.toStrictEqual({ id: 1, name: "Ada" });
    expect(events).toStrictEqual(["acquire", "release"]);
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

  it("rebuilds the Layer after a failed build", async () => {
    await using server = makeServer();
    let builds = 0;

    const flaky = Layer.effectDiscard(
      Effect.suspend(() => {
        builds += 1;

        return builds === 1 ? Effect.fail("transient" as const) : Effect.void;
      })
    );

    const rpc = createRpcQueryUtils(usersRpc, {
      layer: Layer.merge(server.rpc, flaky),
    });

    try {
      const error = await captureFailure(
        rpc.users.get.call({ input: { id: 1 } })
      );

      expect(getExecutionCause(error)).toBeDefined();
      await expect(
        rpc.users.get.call({ input: { id: 2 } })
      ).resolves.toStrictEqual({ id: 2, name: "Ada" });
      expect(builds).toBe(2);
    } finally {
      await rpc.dispose();
    }
  });

  it("keeps a shared build alive when the only first request is aborted", async () => {
    await using server = makeServer();
    let builds = 0;
    const started = Deferred.makeUnsafe<boolean>();
    const gate = Deferred.makeUnsafe<boolean>();

    const slow = Layer.effectDiscard(
      Effect.suspend(() => {
        builds += 1;

        return Deferred.succeed(started, true).pipe(
          Effect.andThen(Deferred.await(gate))
        );
      })
    );

    const rpc = createRpcQueryUtils(usersRpc, {
      layer: Layer.merge(server.rpc, slow),
    });

    try {
      const controller = new AbortController();

      const aborted = captureFailure(
        rpc.users.get.call({ input: { id: 1 }, signal: controller.signal })
      );

      await Effect.runPromise(Deferred.await(started));
      controller.abort();
      await expect(aborted).resolves.toBeDefined();
      const next = rpc.users.get.call({ input: { id: 2 } });
      Deferred.doneUnsafe(gate, Exit.succeed(true));
      await expect(next).resolves.toStrictEqual({ id: 2, name: "Ada" });
      expect(builds).toBe(1);
    } finally {
      await rpc.dispose();
    }
  });

  it("releases an in-flight build on dispose", async () => {
    const events: string[] = [];
    const started = Deferred.makeUnsafe<boolean>();

    const stalled = Layer.effectDiscard(
      Effect.acquireRelease(
        Effect.sync(() => events.push("acquire")),
        () => Effect.sync(() => events.push("release"))
      ).pipe(
        Effect.andThen(Deferred.succeed(started, true)),
        Effect.andThen(Effect.never)
      )
    );

    await using server = makeServer();

    const rpc = createRpcQueryUtils(usersRpc, {
      layer: Layer.merge(server.rpc, stalled),
    });

    const pending = captureFailure(rpc.users.get.call({ input: { id: 1 } }));
    await Effect.runPromise(Deferred.await(started));
    await rpc.dispose();
    expect(events).toStrictEqual(["acquire", "release"]);
    await expect(pending).resolves.toBeDefined();

    const after = await captureFailure(
      rpc.users.get.call({ input: { id: 2 } })
    );

    expect(dieDefect(after)).toMatchObject({ code: "UtilsDisposed" });
  });

  it("builds the Layer once for concurrent first requests", async () => {
    await using server = makeServer();
    let builds = 0;

    const counted = Layer.effectDiscard(
      Effect.sync(() => {
        builds += 1;
      })
    );

    const rpc = createRpcQueryUtils(usersRpc, {
      layer: Layer.merge(server.rpc, counted),
    });

    try {
      await Promise.all([
        rpc.users.get.call({ input: { id: 1 } }),
        rpc.users.get.call({ input: { id: 2 } }),
        rpc.users.get.call({ input: { id: 3 } }),
      ]);
      expect(builds).toBe(1);
    } finally {
      await rpc.dispose();
    }
  });

  it("fails requests after dispose with UtilsDisposed", async () => {
    await using server = makeServer();

    const used = createRpcQueryUtils(usersRpc, {
      layer: server.rpc,
    });

    const unused = createRpcQueryUtils(usersRpc, {
      layer: server.rpc,
    });

    await used.users.get.call({ input: { id: 1 } });
    await used.dispose();
    await unused.dispose();

    const defects = await Promise.all(
      [used, unused].map(async (tree) =>
        dieDefect(
          await captureFailure(tree.users.get.call({ input: { id: 1 } }))
        )
      )
    );

    for (const defect of defects) {
      expect(defect).toBeInstanceOf(EffectRpcQueryConfigError);
      expect(defect).toHaveProperty("code", "UtilsDisposed");
    }
  });

  it("rebuilds the HTTP Layer after a failed build", async () => {
    await using server = makeServer();
    let builds = 0;

    const flaky = Layer.effectDiscard(
      Effect.suspend(() => {
        builds += 1;

        return builds === 1 ? Effect.fail("transient" as const) : Effect.void;
      })
    );

    const http = createHttpApiQueryUtils(usersApi, {
      baseUrl: "http://test.local",
      layer: Layer.merge(server.http, flaky),
    });

    try {
      const error = await captureFailure(
        http.users.get.call({ input: { params: { id: 1 } } })
      );

      const cause = getExecutionCause(error);
      expect(cause && Cause.findErrorOption(cause)).toMatchObject({
        value: "transient",
      });
      await expect(
        http.users.get.call({ input: { params: { id: 2 } } })
      ).resolves.toStrictEqual({ id: 2, name: "Grace" });
      expect(builds).toBe(2);
    } finally {
      await http.dispose();
    }
  });

  it("builds the HTTP Layer once for concurrent first requests", async () => {
    await using server = makeServer();
    let builds = 0;

    const counted = Layer.effectDiscard(
      Effect.sync(() => {
        builds += 1;
      })
    );

    const http = createHttpApiQueryUtils(usersApi, {
      baseUrl: "http://test.local",
      layer: Layer.merge(server.http, counted),
    });

    try {
      await expect(
        Promise.all(
          [1, 2, 3].map(
            async (id) =>
              await http.users.get.call({ input: { params: { id } } })
          )
        )
      ).resolves.toStrictEqual([
        { id: 1, name: "Grace" },
        { id: 2, name: "Grace" },
        { id: 3, name: "Grace" },
      ]);
      expect(builds).toBe(1);
    } finally {
      await http.dispose();
    }
  });

  it("fails HTTP requests after dispose with UtilsDisposed", async () => {
    await using server = makeServer();

    const used = createHttpApiQueryUtils(usersApi, {
      baseUrl: "http://test.local",
      layer: server.http,
    });

    const unused = createHttpApiQueryUtils(usersApi, {
      baseUrl: "http://test.local",
      layer: server.http,
    });

    await used.users.get.call({ input: { params: { id: 1 } } });
    await used.dispose();
    await unused.dispose();

    const defects = await Promise.all(
      [used, unused].map(async (tree) =>
        dieDefect(
          await captureFailure(
            tree.users.get.call({ input: { params: { id: 1 } } })
          )
        )
      )
    );

    for (const defect of defects) {
      expect(defect).toBeInstanceOf(EffectHttpApiQueryConfigError);
      expect(defect).toHaveProperty("code", "UtilsDisposed");
      expect(defect).toHaveProperty("apiId", "users-api");
    }
  });

  it("reports a Layer without the RPC protocol", async () => {
    const rpc = createRpcQueryUtils(usersRpc, {
      // @ts-expect-error The Layer must provide RpcClient.Protocol.
      layer: Layer.empty,
    });

    const defect = dieDefect(
      await captureFailure(rpc.users.get.call({ input: { id: 1 } }))
    );

    expect(defect).toBeInstanceOf(EffectRpcQueryConfigError);
    expect(defect).toHaveProperty("code", "InvalidRpcClient");
    await rpc.dispose();
  });

  it("reports a Layer without an HttpClient", async () => {
    const http = createHttpApiQueryUtils(usersApi, {
      // @ts-expect-error The Layer must provide HttpClient.HttpClient.
      layer: Layer.empty,
    });

    const defect = dieDefect(
      await captureFailure(
        http.users.get.call({ input: { params: { id: 1 } } })
      )
    );

    expect(defect).toBeInstanceOf(EffectHttpApiQueryConfigError);
    expect(defect).toHaveProperty("code", "InvalidHttpClient");
    await http.dispose();
  });

  it("applies transformClient to the HTTP client", async () => {
    await using server = makeServer();

    const http = createHttpApiQueryUtils(usersApi, {
      layer: server.http,
      transformClient: HttpClient.mapRequest(
        HttpClientRequest.prependUrl("http://test.local")
      ),
    });

    try {
      await expect(
        http.users.get.call({ input: { params: { id: 5 } } })
      ).resolves.toStrictEqual({ id: 5, name: "Grace" });
    } finally {
      await http.dispose();
    }
  });

  it("runs a tracked Layer-owned tree inside a query owner", async () => {
    await using server = makeServer();

    const rpc = createRpcQueryUtils(usersRpc, {
      layer: server.rpc,
    });

    const owner = await acquireQueryOwner(
      async (setup) => await Promise.resolve(setup.trackUtils(rpc))
    );

    try {
      await expect(
        owner.queryClient.query(
          owner.resources.users.get.queryOptions({ input: { id: 6 } })
        )
      ).resolves.toStrictEqual({ id: 6, name: "Ada" });
      expect(owner.resources.dispose).toBe(rpc.dispose);
    } finally {
      await owner.dispose();
      await rpc.dispose();
    }
  });
});
