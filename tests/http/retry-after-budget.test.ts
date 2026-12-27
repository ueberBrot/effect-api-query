import { afterEach, describe, expect, it, vi } from "@effect/vitest";
import { QueryClient } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Schema from "effect/Schema";

import {
  createHttpApiQueryUtils,
  createRpcQueryUtils,
  getDeclaredError,
  isRetryableFailure,
  retryExecutionError,
  withRetryAfter,
} from "#effect-api-query";

import { captureFailure } from "../fixtures/async";
import { fetchLayer } from "../fixtures/in-process-server";

const api = HttpApi.make("reports").add(
  HttpApiGroup.make("reports").add(
    HttpApiEndpoint.get("get", "/report", { success: Schema.String })
  )
);

const group = RpcGroup.make(Rpc.make("report", { success: Schema.String }));

const refuse = (
  headers: Readonly<Record<string, string>>,
  makeBody: () => BodyInit | null = () => JSON.stringify("busy")
) => {
  const state = { calls: 0 };

  const layer = fetchLayer(async () => {
    state.calls += 1;

    return await Promise.resolve(
      new Response(makeBody(), { status: 503, headers })
    );
  });

  return { layer, state };
};

const lostBody = () =>
  new ReadableStream<Uint8Array>({
    pull: (controller) => {
      controller.error(new TypeError("terminated"));
    },
  });

const retry = retryExecutionError();

interface ReadOptions {
  readonly baseUrl?: string;
  readonly retry?: typeof retry;
}

const testServer: ReadOptions = { baseUrl: "http://test.local" };

const readHttp = async (
  layer: Layer.Layer<HttpClient.HttpClient>,
  { baseUrl, retry: retryQuery = retry }: ReadOptions = testServer
) => {
  await using http = createHttpApiQueryUtils(api, { baseUrl, layer });

  return await captureFailure(
    new QueryClient().query({
      ...http.reports.get.queryOptions(),
      retry: retryQuery,
      retryDelay: 0,
    })
  );
};

const protocol = RpcClient.layerProtocolHttp({ url: "http://test.local/rpc" });

const checkedProtocol = protocol.pipe(
  Layer.updateService(HttpClient.HttpClient, HttpClient.filterStatusOk)
);

const readRpc = async (
  layer: Layer.Layer<HttpClient.HttpClient>,
  protocolLayer = checkedProtocol
) => {
  await using rpc = createRpcQueryUtils(group, {
    layer: protocolLayer.pipe(
      Layer.provide([RpcSerialization.layerNdjson, layer])
    ),
  });

  return await captureFailure(
    new QueryClient().query({
      ...rpc.report.queryOptions(),
      retry,
      retryDelay: 0,
    })
  );
};

describe("retryExecutionError with withRetryAfter", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe.each([
    ["HTTP", readHttp],
    ["RPC", readRpc],
  ] as const)("over %s", (_protocol, read) => {
    it.each([
      ["stops when the plugin used its retries", { "retry-after": "0" }, 4],
      ["stops when the server asks for too long", { "retry-after": "60" }, 1],
      ["retries a response that names no delay", {}, 4],
    ] as const)("%s", async (_name, headers, calls) => {
      const { layer, state } = refuse(headers);
      const error = await read(layer.pipe(withRetryAfter()));

      expect({
        calls: state.calls,
        canRetry: isRetryableFailure(getDeclaredError(error)),
      }).toStrictEqual({ calls, canRetry: true });
    });
  });

  it.each<readonly [string, () => BodyInit | null]>([
    ["lost", lostBody],
    ["empty", () => null],
  ])(
    "stops over RPC without a status check when the body is %s",
    async (_name, makeBody) => {
      const { layer, state } = refuse({ "retry-after": "60" }, makeBody);
      await readRpc(layer.pipe(withRetryAfter()), protocol);
      expect(state.calls).toBe(1);
    }
  );

  it("does not ask shouldRetry about a response that the plugin gave up on", async () => {
    const { layer, state } = refuse({ "retry-after": "60" });

    await readHttp(layer.pipe(withRetryAfter()), {
      ...testServer,
      retry: retryExecutionError({ shouldRetry: () => true }),
    });

    expect(state.calls).toBe(1);
  });

  it("retries a lost connection after middleware sent the same request again", async () => {
    vi.stubGlobal("location", new URL("http://test.local/"));
    const state = { calls: 0 };

    const layer = fetchLayer(async () => {
      state.calls += 1;

      return await (state.calls === 1
        ? Promise.resolve(
            new Response(null, {
              status: 503,
              headers: { "retry-after": "0" },
            })
          )
        : Promise.reject(new TypeError("connection reset")));
    });

    const resending = Layer.effect(
      HttpClient.HttpClient,
      HttpClient.HttpClient.pipe(
        Effect.map(HttpClient.retryTransient({ times: 1 })),
        Effect.map(
          HttpClient.transformResponse(
            Effect.provideService(HttpClient.TracerPropagationEnabled, false)
          )
        )
      )
    ).pipe(Layer.provide(layer.pipe(withRetryAfter({ maxRetries: 0 }))));

    await readHttp(resending, {});
    expect(state.calls).toBe(9);
  });

  it("retries a response with the header when the client has no plugin", async () => {
    const { layer, state } = refuse({ "retry-after": "60" });
    await readHttp(layer);
    expect(state.calls).toBe(4);
  });

  it("recognizes the response behind other client middleware", async () => {
    const { layer, state } = refuse({ "retry-after": "60" });

    const observed = Layer.effect(
      HttpClient.HttpClient,
      HttpClient.HttpClient.pipe(Effect.map(HttpClient.tap(() => Effect.void)))
    ).pipe(Layer.provide(layer.pipe(withRetryAfter())));

    await readHttp(observed);
    expect(state.calls).toBe(1);
  });
});
