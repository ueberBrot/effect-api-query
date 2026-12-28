import { describe, expect, it } from "@effect/vitest";
import { MutationObserver, QueryClient } from "@tanstack/query-core";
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
  EffectHttpApiQueryError,
  EffectRpcQueryError,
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
    }),
    HttpApiEndpoint.get("failing", "/failing/:id", {
      params: { id: Schema.Int },
      success: Schema.Int,
      error: Schema.TaggedStruct("ReadFailed", {}),
    }),
    HttpApiEndpoint.get("report", "/report/:id", {
      params: { id: Schema.Int },
      success: Schema.Int,
      error: [
        Schema.TaggedStruct("ReadFailed", {}),
        Schema.String.pipe(HttpApiSchema.asText()),
      ],
    }),
    HttpApiEndpoint.post("create", "/users", {
      success: Schema.Int,
      error: Schema.TaggedStruct("CreateFailed", {}),
    })
  )
);

const usersRpc = RpcGroup.make(
  Rpc.make("users.read", {
    payload: { id: Schema.Int },
    success: Schema.Int,
    error: NotFound,
  }),
  Rpc.make("users.create", { success: Schema.Int })
);

const makeRpcServer = () =>
  serveRpc(
    usersRpc,
    usersRpc.toLayer({
      "users.read": ({ id }) => Effect.fail(NotFound.make({ id })),
      "users.create": () => Effect.succeed(1),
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

const readReport = async (
  http: ReturnType<typeof makeHttp>,
  queryClient: QueryClient
) =>
  await queryClient.query({
    ...http.users.report.queryOptions({ input: { params: { id: 1 } } }),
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

const readFailing = async (
  http: ReturnType<typeof makeHttp>,
  queryClient: QueryClient
) =>
  await queryClient.query({
    ...http.users.failing.queryOptions({ input: { params: { id: 1 } } }),
    retry: retryExecutionError(),
    retryDelay: 0,
  });

const createUser =
  (policy?: Parameters<typeof retryExecutionError>[0]) =>
  async (http: ReturnType<typeof makeHttp>, queryClient: QueryClient) =>
    await new MutationObserver(queryClient, {
      ...http.users.create.mutationOptions(),
      retry: retryExecutionError(policy),
      retryDelay: 0,
    }).mutate();

const callCreateUser = async (
  http: ReturnType<typeof makeHttp>,
  queryClient: QueryClient
) =>
  await new MutationObserver(queryClient, {
    mutationFn: async () => await http.users.create.call(),
    retry: retryExecutionError(),
    retryDelay: 0,
  }).mutate();

const makeRpc = (reply: Reply, checkStatus: boolean) => {
  const protocol = RpcClient.layerProtocolHttp({
    url: "http://test.local/rpc",
  });

  return createRpcQueryUtils(usersRpc, {
    layer: (checkStatus
      ? protocol.pipe(
          Layer.updateService(HttpClient.HttpClient, HttpClient.filterStatusOk)
        )
      : protocol
    ).pipe(Layer.provide([RpcSerialization.layerJson, fetchLayer(reply)])),
  });
};

const readRpc = async (
  rpc: ReturnType<typeof makeRpc>,
  queryClient: QueryClient
) =>
  await queryClient.query({
    ...rpc.users.read.queryOptions({ input: { id: 1 } }),
    retry: retryExecutionError(),
    retryDelay: 0,
  });

const createRpc = async (
  rpc: ReturnType<typeof makeRpc>,
  queryClient: QueryClient
) =>
  await new MutationObserver(queryClient, {
    ...rpc.users.create.mutationOptions(),
    retry: retryExecutionError(),
    retryDelay: 0,
  }).mutate();

const rpcAttempts = async (
  reply: Reply,
  checkStatus = false,
  run = readRpc
) => {
  const { state, counted } = countedReplies(reply);
  const rpc = makeRpc(counted, checkStatus);

  const queryClient = new QueryClient();

  try {
    await captureFailure(run(rpc, queryClient));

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

const decodeFailure = (cause: Error) =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.DecodeError({
      request,
      response: statusResponse(200),
      cause,
    }),
  });

const httpErrorOf = (cause: Cause.Cause<HttpClientError.HttpClientError>) =>
  new EffectHttpApiQueryError(
    { apiId: "a", groupId: "users", endpoint: "read", method: "GET" },
    "query",
    cause
  );

const httpFailureOf = (cause: Cause.Cause<HttpClientError.HttpClientError>) =>
  getDeclaredError(httpErrorOf(cause));

const rpcHttpFailure = (status: number) =>
  new RpcClientError.RpcClientError({
    reason: HttpClientError.HttpClientErrorSchema.fromHttpClientError(
      httpFailure(status)
    ),
  });

const gatewayPage =
  (status: number, contentType = "text/html"): Reply =>
  async () =>
    await Promise.resolve(
      new Response("<html><body>Gateway error</body></html>", {
        status,
        headers: { "content-type": contentType },
      })
    );

const gatewayUnavailable = gatewayPage(
  HttpStatus.fromLiteral("ServiceUnavailable")
);

const lostBody =
  (status = 200, cause: Error = new TypeError("terminated")): Reply =>
  async () =>
    await Promise.resolve(
      new Response(
        new ReadableStream({
          start: (controller) => {
            controller.enqueue(new TextEncoder().encode("["));
          },
          pull: (controller) => {
            controller.error(cause);
          },
        }),
        { status, headers: { "content-type": "application/json" } }
      )
    );

const retriedStatuses = (failure: (status: number) => Error) =>
  Array.from({ length: 400 }, (_, index) => 200 + index).filter((status) =>
    isRetryableFailure(failure(status))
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

  it("retries a connection lost while the HTTP body arrives", async () => {
    await expect(httpAttempts(lostBody(), readPlain)).resolves.toBe(4);
  });

  describe("mutations", () => {
    const declared = HttpStatus.fromLiteral("InternalServerError");
    const unavailable = HttpStatus.fromLiteral("ServiceUnavailable");

    it.each([
      ["a lost success body", lostBody()],
      ["a lost body on a declared status", lostBody(declared)],
      ["a gateway page on a declared status", gatewayPage(declared)],
    ])("does not repeat a write after %s", async (_name, reply) => {
      await expect(
        Promise.all([
          httpAttempts(reply, createUser()),
          httpAttempts(reply, createUser({ shouldRetry: isRetryableFailure })),
          httpAttempts(reply, callCreateUser),
        ])
      ).resolves.toStrictEqual([1, 1, 1]);
    });

    it("lets shouldRetry repeat a write whose success body is lost", async () => {
      await expect(
        httpAttempts(lostBody(), createUser({ shouldRetry: () => true }))
      ).resolves.toBe(4);
    });

    it("does not repeat a write over RPC after a lost body", async () => {
      await expect(rpcAttempts(lostBody(), false, createRpc)).resolves.toBe(1);
    });

    it("repeats a write that has no answer or an undeclared transient status", async () => {
      await expect(
        Promise.all([
          httpAttempts(unreachable, createUser()),
          httpAttempts(json({}, unavailable), createUser()),
          httpAttempts(lostBody(unavailable), createUser()),
          rpcAttempts(unreachable, false, createRpc),
        ])
      ).resolves.toStrictEqual([4, 4, 4, 4]);
    });
  });

  it("stops at an invalid retry limit", async () => {
    await expect(
      httpAttempts(unreachable, createUser({ maxRetries: Number.NaN }))
    ).resolves.toBe(1);
  });

  it("retries a connection lost while the body of a declared error arrives", async () => {
    await expect(
      Promise.all([
        httpAttempts(
          lostBody(HttpStatus.fromLiteral("InternalServerError")),
          readFailing
        ),
        httpAttempts(lostBody(HttpStatus.fromLiteral("NotFound")), readUser),
      ])
    ).resolves.toStrictEqual([4, 4]);
  });

  it("does not retry an aborted HTTP body", async () => {
    await expect(
      httpAttempts(
        lostBody(200, new DOMException("aborted", "AbortError")),
        readPlain
      )
    ).resolves.toBe(1);
  });

  it("retries a gateway page when the error declares several content types", async () => {
    await expect(
      httpAttempts(
        gatewayPage(HttpStatus.fromLiteral("InternalServerError")),
        readReport
      )
    ).resolves.toBe(4);
  });

  it("does not retry an HTTP body that is not JSON", async () => {
    await expect(
      httpAttempts(gatewayPage(200, "application/json"), readPlain)
    ).resolves.toBe(1);
  });

  it.each(["text/html", "application/json"])(
    "retries a %s gateway page on a declared transient status",
    async (contentType) => {
      await expect(
        httpAttempts(
          gatewayPage(
            HttpStatus.fromLiteral("InternalServerError"),
            contentType
          ),
          readFailing
        )
      ).resolves.toBe(4);
    }
  );

  it("does not retry a declared error on a transient status", async () => {
    await expect(
      httpAttempts(
        json(
          { _tag: "ReadFailed" },
          HttpStatus.fromLiteral("InternalServerError")
        ),
        readFailing
      )
    ).resolves.toBe(1);
  });

  it("does not retry a gateway page on a declared permanent status", async () => {
    await expect(
      httpAttempts(gatewayPage(HttpStatus.fromLiteral("NotFound")), readUser)
    ).resolves.toBe(1);
  });

  it("returns the status error of a gateway page on a declared status", async () => {
    const http = makeHttp(gatewayUnavailable);

    const declared = makeHttp(
      gatewayPage(HttpStatus.fromLiteral("InternalServerError"))
    );

    const queryClient = new QueryClient();

    try {
      const failures = await Promise.all(
        [readPlain(http, queryClient), readFailing(declared, queryClient)].map(
          async (run) => getDeclaredError(await captureFailure(run))
        )
      );

      expect(
        failures.map(
          (failure) =>
            HttpClientError.isHttpClientError(failure) &&
            failure.response?.status
        )
      ).toStrictEqual([503, 500]);
    } finally {
      queryClient.clear();
      await Promise.all([http.dispose(), declared.dispose()]);
    }
  });

  it("retries a connection lost while the RPC body arrives", async () => {
    await expect(rpcAttempts(lostBody())).resolves.toBe(4);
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

  it("retries exactly the documented response statuses over HTTP and RPC", () => {
    const transient = [408, 429, 500, 502, 503, 504];

    expect({
      http: retriedStatuses(httpFailure),
      rpc: retriedStatuses(rpcHttpFailure),
    }).toStrictEqual({ http: transient, rpc: transient });
  });

  it("returns one failure only for the two halves of one HTTP response", () => {
    const status = Cause.fail(
      httpFailure(HttpStatus.fromLiteral("ServiceUnavailable"))
    );

    const lost = decodeFailure(new TypeError("terminated"));
    const pair = Cause.combine(status, Cause.fail(lost));

    const otherResponse = new HttpClientError.HttpClientError({
      reason: new HttpClientError.DecodeError({
        request: HttpClientRequest.get("http://test.local/other"),
        response: statusResponse(200),
      }),
    });

    const transport = new HttpClientError.HttpClientError({
      reason: new HttpClientError.TransportError({ request }),
    });

    expect({
      pair: httpFailureOf(pair),
      three: httpFailureOf(Cause.combine(pair, Cause.fail(lost))),
      unrelated: httpFailureOf(
        Cause.combine(status, Cause.fail(otherResponse))
      ),
      transport: httpFailureOf(Cause.combine(status, Cause.fail(transport))),
      withoutStatus: httpFailureOf(
        Cause.combine(Cause.fail(transport), Cause.fail(lost))
      ),
      rpc: getDeclaredError(
        new EffectRpcQueryError("users.read", "query", pair)
      ),
    }).toStrictEqual({
      pair: lost,
      three: undefined,
      unrelated: undefined,
      transport: undefined,
      withoutStatus: undefined,
      rpc: undefined,
    });
  });

  it("retries a read only after a lost body", () => {
    const tooLarge = Object.assign(new Error("maxBytes exceeded"), {
      _tag: "MaxBytesError",
    });

    const retried = (cause: Error) =>
      retryExecutionError()(0, httpErrorOf(Cause.fail(decodeFailure(cause))));

    expect({
      lost: retried(new TypeError("terminated")),
      malformed: retried(new SyntaxError("bad JSON")),
      aborted: retried(new DOMException("aborted", "AbortError")),
      foreignAbort: retried({ name: "AbortError", message: "aborted" }),
      foreignMalformed: retried({ name: "SyntaxError", message: "bad JSON" }),
      tooLarge: retried(tooLarge),
      predicateAlone: isRetryableFailure(
        decodeFailure(new TypeError("terminated"))
      ),
    }).toStrictEqual({
      lost: true,
      malformed: false,
      aborted: false,
      foreignAbort: false,
      foreignMalformed: false,
      tooLarge: false,
      predicateAlone: false,
    });
  });

  it("classifies single typed failures", () => {
    const socketClosed = new RpcClientError.RpcClientError({
      reason: new Socket.SocketCloseError({ code: 1006 }),
    });

    expect({
      socketClosed: isRetryableFailure(socketClosed),
      declared: isRetryableFailure({ _tag: "NotFound", id: 1 }),
      other: isRetryableFailure(new Error("boom")),
    }).toStrictEqual({
      socketClosed: true,
      declared: false,
      other: false,
    });
  });
});
