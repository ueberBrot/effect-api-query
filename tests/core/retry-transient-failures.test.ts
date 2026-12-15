import { describe, expect, it } from "@effect/vitest";
import { QueryClient } from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpStatus from "effect/http/HttpStatus";
import * as Layer from "effect/Layer";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcClientError from "effect/rpc/RpcClientError";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";

import {
  createHttpApiQueryUtils,
  createRpcQueryUtils,
  getDeclaredError,
  isRetryableFailure,
  retryExecutionError,
} from "#effect-api-query";

import { captureFailure } from "../fixtures/async";
import { fetchLayer, serveRpc } from "../fixtures/in-process-server";
import type { FetchHandler as Reply } from "../fixtures/in-process-server";

const NotFound = Schema.TaggedStruct("NotFound", { id: Schema.Int });

const usersApi = HttpApi.make("retry-api").add(
  HttpApiGroup.make("users").add(
    HttpApiEndpoint.get("read", "/users/:id", {
      params: { id: Schema.Int },
      success: Schema.Int,
      error: NotFound.pipe(HttpApiSchema.status("NotFound")),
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

const makeRpcServer = () =>
  serveRpc(
    usersRpc,
    usersRpc.toLayer({
      "users.read": ({ id }) => Effect.fail(NotFound.make({ id })),
    })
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

const makeTimedHttp = (reply: Reply) =>
  createHttpApiQueryUtils(usersApi, {
    baseUrl: "http://test.local",
    layer: fetchLayer(reply),
    /* oxlint-disable effecttsgo/any-unknown-in-error-context */
    transformResponse: (effect) => Effect.timeout(effect, "10 millis"),
    /* oxlint-enable effecttsgo/any-unknown-in-error-context */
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
      status: HttpStatus.fromLiteral("ServiceUnavailable"),
      headers: { "content-type": "text/html" },
    })
  );

describe("retrying transient transport failures", () => {
  it("does not retry a declared HTTP error", async () => {
    await expect(
      httpAttempts(
        json({ _tag: "NotFound", id: 1 }, HttpStatus.fromLiteral("NotFound")),
        readUser
      )
    ).resolves.toBe(1);
  });

  it("retries an HTTP transport failure up to three times", async () => {
    await expect(httpAttempts(unreachable, readPlain)).resolves.toBe(4);
  });

  it("retries an HTTP timeout from transformResponse up to three times", async () => {
    const { state, counted } = countedReplies(
      async () =>
        await Promise.resolve(
          new Response(new ReadableStream(), {
            headers: { "content-type": "application/json" },
          })
        )
    );

    const http = makeTimedHttp(counted);
    const queryClient = new QueryClient();

    try {
      const error = await captureFailure(
        queryClient.query({
          ...http.users.plain.queryOptions({ input: { params: { id: 1 } } }),
          retry: retryExecutionError(),
          retryDelay: 0,
        })
      );

      expect({
        timedOut: Cause.isTimeoutError(getDeclaredError(error)),
        calls: state.calls,
      }).toStrictEqual({ timedOut: true, calls: 4 });
    } finally {
      queryClient.clear();
      await http.dispose();
    }
  });

  it("does not retry an undeclared HTTP 404", async () => {
    await expect(
      httpAttempts(json({}, HttpStatus.fromLiteral("NotFound")), readPlain)
    ).resolves.toBe(1);
  });

  it("retries an undeclared HTTP 503", async () => {
    await expect(
      httpAttempts(
        json({}, HttpStatus.fromLiteral("ServiceUnavailable")),
        readPlain
      )
    ).resolves.toBe(4);
  });

  it("does not retry a declared RPC error", async () => {
    await using server = makeRpcServer();
    await expect(rpcAttempts(server.handler)).resolves.toBe(1);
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
    await using server = makeRpcServer();
    await expect(rpcAttempts(server.handler, true)).resolves.toBe(1);
  });

  it("does not retry an RPC gateway 503 with an HTML body", async () => {
    await expect(rpcAttempts(gatewayUnavailable)).resolves.toBe(1);
  });

  it("retries an RPC gateway 503 when the protocol client filters statuses", async () => {
    await expect(rpcAttempts(gatewayUnavailable, true)).resolves.toBe(4);
  });

  it.each([
    [HttpStatus.fromLiteral("RequestTimeout"), true],
    [HttpStatus.fromLiteral("TooManyRequests"), true],
    [HttpStatus.fromLiteral("InternalServerError"), true],
    [HttpStatus.fromLiteral("BadGateway"), true],
    [HttpStatus.fromLiteral("ServiceUnavailable"), true],
    [HttpStatus.fromLiteral("GatewayTimeout"), true],
    [HttpStatus.fromLiteral("Conflict"), false],
    [HttpStatus.fromLiteral("NotImplemented"), false],
    [HttpStatus.fromLiteral("HttpVersionNotSupported"), false],
    [HttpStatus.fromLiteral("NetworkAuthenticationRequired"), false],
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
      timeout: isRetryableFailure(new Cause.TimeoutError()),
      declared: isRetryableFailure({ _tag: "NotFound", id: 1 }),
      other: isRetryableFailure(new Error("boom")),
    }).toStrictEqual({
      socketClosed: true,
      rpcDefect: false,
      timeout: true,
      declared: false,
      other: false,
    });
  });
});
