import { describe, expect, it } from "@effect/vitest";
import { QueryClient } from "@tanstack/query-core";
import { Effect, Layer, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
  HttpRouter,
  HttpServer,
} from "effect/http";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";
import {
  Rpc,
  RpcClient,
  RpcClientError,
  RpcGroup,
  RpcSerialization,
  RpcServer,
} from "effect/rpc";
import { Socket } from "effect/socket";

import {
  createHttpApiQueryUtils,
  createRpcQueryUtils,
  isRetryableFailure,
  retryExecutionError,
} from "#effect-api-query";

import { captureFailure } from "./fixtures/async";

const NotFound = Schema.TaggedStruct("NotFound", { id: Schema.Int });

const usersApi = HttpApi.make("retry-api").add(
  HttpApiGroup.make("users").add(
    HttpApiEndpoint.get("read", "/users/:id", {
      params: { id: Schema.Int },
      success: Schema.Int,
      error: NotFound.pipe(HttpApiSchema.status(404)),
    }),
    HttpApiEndpoint.get("plain", "/plain/:id", {
      params: { id: Schema.Int },
      success: Schema.Int,
    })
  )
);

const usersRpc = RpcGroup.make(
  Rpc.make("users.read", {
    payload: { id: Schema.Int },
    success: Schema.Int,
    error: NotFound,
  })
);

type Reply = (request: Request) => Promise<Response>;

const fetchLayer = (reply: Reply) =>
  FetchHttpClient.layer.pipe(
    Layer.provide(
      Layer.succeed(
        FetchHttpClient.Fetch,
        async (input: RequestInfo | URL, init?: RequestInit) =>
          await reply(new Request(input, init))
      )
    )
  );

const makeRpcServer = () =>
  HttpRouter.toWebHandler(
    RpcServer.layerHttp({
      group: usersRpc,
      path: "/rpc",
      protocol: "http",
    }).pipe(
      Layer.provide(
        usersRpc.toLayer({
          "users.read": ({ id }) => Effect.fail(NotFound.make({ id })),
        })
      ),
      Layer.provide(RpcSerialization.layerJson),
      Layer.provide(HttpServer.layerServices)
    ),
    { disableLogger: true }
  );

const countedReplies = (reply: Reply) => {
  const state = { calls: 0 };
  const counted: Reply = async (request) => {
    state.calls += 1;
    return await reply(request);
  };
  return { state, counted };
};

const unreachable: Reply = async () =>
  await Promise.reject(new TypeError("fetch failed"));

const makeHttp = (reply: Reply) =>
  createHttpApiQueryUtils(usersApi, {
    baseUrl: "http://test.local",
    layer: fetchLayer(reply),
  });

const httpAttempts = async (
  reply: Reply,
  run: (
    http: ReturnType<typeof makeHttp>,
    queryClient: QueryClient
  ) => Promise<number>
) => {
  const { state, counted } = countedReplies(reply);
  const http = makeHttp(counted);
  const queryClient = new QueryClient();
  try {
    await captureFailure(run(http, queryClient));
    return state.calls;
  } finally {
    queryClient.clear();
    await http.dispose();
  }
};

const readUser = async (
  http: ReturnType<typeof makeHttp>,
  queryClient: QueryClient
) =>
  await queryClient.query({
    ...http.users.read.queryOptions({ input: { params: { id: 1 } } }),
    retry: retryExecutionError(),
    retryDelay: 0,
  });

const readPlain = async (
  http: ReturnType<typeof makeHttp>,
  queryClient: QueryClient
) =>
  await queryClient.query({
    ...http.users.plain.queryOptions({ input: { params: { id: 1 } } }),
    retry: retryExecutionError(),
    retryDelay: 0,
  });

const rpcAttempts = async (reply: Reply, checkStatus = false) => {
  const { state, counted } = countedReplies(reply);
  const protocol = RpcClient.layerProtocolHttp({
    url: "http://test.local/rpc",
  });
  const rpc = createRpcQueryUtils(usersRpc, {
    layer: (checkStatus
      ? protocol.pipe(
          Layer.updateService(HttpClient.HttpClient, HttpClient.filterStatusOk)
        )
      : protocol
    ).pipe(Layer.provide([RpcSerialization.layerJson, fetchLayer(counted)])),
  });
  const queryClient = new QueryClient();
  try {
    await captureFailure(
      queryClient.query({
        ...rpc.users.read.queryOptions({ input: { id: 1 } }),
        retry: retryExecutionError(),
        retryDelay: 0,
      })
    );
    return state.calls;
  } finally {
    queryClient.clear();
    await rpc.dispose();
  }
};

const json =
  (body: Readonly<Record<string, string | number>>, status: number): Reply =>
  async () =>
    await Promise.resolve(Response.json(body, { status }));

const request = HttpClientRequest.get("http://test.local/users/1");

const statusResponse = (status: number) =>
  HttpClientResponse.fromWeb(request, new Response(null, { status }));

const httpFailure = (status: number) =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.StatusCodeError({
      request,
      response: statusResponse(status),
    }),
  });

const ResponseStatus = Schema.Int.check(
  Schema.isBetween({ minimum: 200, maximum: 599 })
);

const rpcHttpFailure = (status: number) =>
  new RpcClientError.RpcClientError({
    reason: HttpClientError.HttpClientErrorSchema.fromHttpClientError(
      httpFailure(status)
    ),
  });

const gatewayUnavailable: Reply = async () =>
  await Promise.resolve(
    new Response("<html><body>503 Service Unavailable</body></html>", {
      status: 503,
      headers: { "content-type": "text/html" },
    })
  );

describe("retrying transient transport failures", () => {
  it("does not retry a declared HTTP error", async () => {
    await expect(
      httpAttempts(json({ _tag: "NotFound", id: 1 }, 404), readUser)
    ).resolves.toBe(1);
  });

  it("retries an HTTP transport failure up to three times", async () => {
    await expect(httpAttempts(unreachable, readPlain)).resolves.toBe(4);
  });

  it("does not retry an undeclared HTTP 404", async () => {
    await expect(httpAttempts(json({}, 404), readPlain)).resolves.toBe(1);
  });

  it("retries an undeclared HTTP 503", async () => {
    await expect(httpAttempts(json({}, 503), readPlain)).resolves.toBe(4);
  });

  it("does not retry a declared RPC error", async () => {
    const server = makeRpcServer();
    try {
      await expect(rpcAttempts(server.handler)).resolves.toBe(1);
    } finally {
      await server.dispose();
    }
  });

  it("retries an RPC transport failure up to three times", async () => {
    await expect(rpcAttempts(unreachable)).resolves.toBe(4);
  });

  it("does not retry an RPC protocol defect", async () => {
    await expect(
      rpcAttempts(async () => await Promise.resolve(new Response("not json")))
    ).resolves.toBe(1);
  });

  it("does not retry a declared RPC error when the protocol client filters statuses", async () => {
    const server = makeRpcServer();
    try {
      await expect(rpcAttempts(server.handler, true)).resolves.toBe(1);
    } finally {
      await server.dispose();
    }
  });

  it("does not retry an RPC gateway 503 with an HTML body", async () => {
    await expect(rpcAttempts(gatewayUnavailable)).resolves.toBe(1);
  });

  it("retries an RPC gateway 503 when the protocol client filters statuses", async () => {
    await expect(rpcAttempts(gatewayUnavailable, true)).resolves.toBe(4);
  });

  it.each([
    [408, true],
    [429, true],
    [500, true],
    [502, true],
    [503, true],
    [504, true],
    [409, false],
    [501, false],
    [505, false],
    [511, false],
  ])(
    "classifies HTTP status %i over HTTP and RPC as retryable: %s",
    (status, retryable) => {
      expect({
        http: isRetryableFailure(httpFailure(status)),
        rpc: isRetryableFailure(rpcHttpFailure(status)),
      }).toStrictEqual({ http: retryable, rpc: retryable });
    }
  );

  it.prop(
    "classifies every response status like Effect's transient response check over HTTP and RPC",
    { status: ResponseStatus },
    ({ status }) => {
      const retryable = HttpClient.isTransientResponse(statusResponse(status));
      expect({
        http: isRetryableFailure(httpFailure(status)),
        rpc: isRetryableFailure(rpcHttpFailure(status)),
      }).toStrictEqual({ http: retryable, rpc: retryable });
    }
  );

  it("classifies single typed failures", () => {
    const socketClosed = new RpcClientError.RpcClientError({
      reason: new Socket.SocketCloseError({ code: 1006 }),
    });
    const rpcDefect = new RpcClientError.RpcClientError({
      reason: new RpcClientError.RpcClientDefect({
        message: "Error decoding HTTP response",
        cause: "not json",
      }),
    });
    expect({
      socketClosed: isRetryableFailure(socketClosed),
      rpcDefect: isRetryableFailure(rpcDefect),
      declared: isRetryableFailure({ _tag: "NotFound", id: 1 }),
      other: isRetryableFailure(new Error("boom")),
    }).toStrictEqual({
      socketClosed: true,
      rpcDefect: false,
      declared: false,
      other: false,
    });
  });
});
