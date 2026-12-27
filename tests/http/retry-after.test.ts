import { Readable } from "node:stream";

import { describe, expect, it } from "@effect/vitest";
import { QueryClient } from "@tanstack/query-core";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  createHttpApiQueryUtils,
  createRpcQueryUtils,
  withRetryAfter,
} from "#effect-api-query";

import { fetchLayer, serveRpc } from "../fixtures/in-process-server";

const makeServer = (
  answers: readonly (readonly [status: number, retryAfter?: string])[]
) => {
  const requests: string[] = [];

  const layer = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() => {
        const [status, retryAfter] = answers[requests.length] ?? [200];
        requests.push(request.method);

        return HttpClientResponse.fromWeb(
          request,
          Response.json("ready", {
            status,
            headers:
              retryAfter === undefined ? {} : { "retry-after": retryAfter },
          })
        );
      })
    )
  );

  return { layer, requests };
};

const send = (
  layer: Layer.Layer<HttpClient.HttpClient>,
  request = HttpClientRequest.get("https://api.test/report")
) =>
  HttpClient.HttpClient.pipe(
    Effect.flatMap((client) => client.execute(request)),
    Effect.map(({ status }) => status),
    Effect.provide(layer)
  );

describe(withRetryAfter, () => {
  it.effect.prop(
    "sends the request again exactly when the server asks, up to the longest allowed wait",
    {
      status: Schema.Literals([429, 503]),
      seconds: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 })),
      maxDelay: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 })),
    },
    ({ status, seconds, maxDelay }) =>
      Effect.gen(function* waitForServer() {
        const { layer, requests } = makeServer([[status, String(seconds)]]);

        const fiber = yield* Effect.forkChild(
          send(
            layer.pipe(withRetryAfter({ maxDelay: Duration.seconds(maxDelay) }))
          )
        );

        yield* TestClock.adjust(seconds * 1000 - 1);
        expect(requests).toHaveLength(1);
        yield* TestClock.adjust(1);

        const waits = seconds <= maxDelay;
        expect(yield* Fiber.join(fiber)).toBe(waits ? 200 : status);
        expect(requests).toHaveLength(waits ? 2 : 1);
      }),
    { arbitrary: { runs: 50 } }
  );

  it.effect("accepts an HTTP date", () =>
    Effect.gen(function* waitForDate() {
      const { layer, requests } = makeServer([
        [503, "Thu, 01 Jan 1970 00:00:30 GMT"],
      ]);

      const fiber = yield* Effect.forkChild(send(layer.pipe(withRetryAfter())));
      yield* TestClock.adjust(29_999);
      expect(requests).toHaveLength(1);
      yield* TestClock.adjust(1);
      expect(yield* Fiber.join(fiber)).toBe(200);
    })
  );

  it.effect("sends nothing more when it is interrupted while waiting", () =>
    Effect.gen(function* interruptWait() {
      const { layer, requests } = makeServer([[429, "20"]]);
      const fiber = yield* Effect.forkChild(send(layer.pipe(withRetryAfter())));
      yield* TestClock.adjust(10_000);
      yield* Fiber.interrupt(fiber);
      yield* TestClock.adjust(20_000);
      expect(requests).toHaveLength(1);
    })
  );

  it.each([
    ["no Retry-After header", [429], 429],
    ["an invalid header", [429, "soon"], 429],
    ["a status that can follow a partial write", [500, "0"], 500],
    ["a delay above the default limit", [429, "31"], 429],
  ] as const)(
    "sends the request once for %s",
    async (_name, answer, expected) => {
      const { layer, requests } = makeServer([answer]);

      const status = await Effect.runPromise(
        send(layer.pipe(withRetryAfter()))
      );

      expect(status).toBe(expected);
      expect(requests).toHaveLength(1);
    }
  );

  it.live("returns the last response when the retries are used up", () =>
    Effect.gen(function* useUpRetries() {
      const busy = [429, "0"] as const;

      const { layer, requests } = makeServer(
        Array.from({ length: 9 }, () => busy)
      );

      const fallback = yield* send(layer.pipe(withRetryAfter()));
      expect(fallback).toBe(429);
      expect(requests).toHaveLength(4);
      yield* send(layer.pipe(withRetryAfter({ maxRetries: 1 })));
      expect(requests).toHaveLength(6);
      yield* send(layer.pipe(withRetryAfter({ maxRetries: 0 })));
      expect(requests).toHaveLength(7);
    })
  );

  it.effect("sends a streamed body once", () =>
    Effect.gen(function* sendStream() {
      for (const body of [
        HttpBody.stream(Stream.make(new Uint8Array([1]))),
        HttpBody.raw(new ReadableStream()),
        HttpBody.raw(Readable.from(["payload"])),
      ]) {
        const { layer, requests } = makeServer([[503, "0"]]);

        const upload = HttpClientRequest.post("https://api.test/report").pipe(
          HttpClientRequest.setBody(body)
        );

        expect(yield* send(layer.pipe(withRetryAfter()), upload)).toBe(503);
        expect(requests).toHaveLength(1);
      }
    })
  );

  it("covers generated queries and mutations", async () => {
    const api = HttpApi.make("reports").add(
      HttpApiGroup.make("reports")
        .add(HttpApiEndpoint.get("get", "/report", { success: Schema.String }))
        .add(
          HttpApiEndpoint.post("send", "/report", { success: Schema.String })
        )
    );

    const { layer, requests } = makeServer([
      [429, "0"],
      [200],
      [503, "0"],
      [200],
    ]);

    await using http = createHttpApiQueryUtils(api, {
      baseUrl: "https://api.test",
      layer: layer.pipe(withRetryAfter()),
    });

    const queryClient = new QueryClient();
    await expect(
      queryClient.query(http.reports.get.queryOptions())
    ).resolves.toBe("ready");
    await expect(http.reports.send.call()).resolves.toBe("ready");
    expect(requests).toStrictEqual(["GET", "GET", "POST", "POST"]);
  });

  it("covers RPC over HTTP", async () => {
    const group = RpcGroup.make(Rpc.make("report", { success: Schema.String }));

    await using server = serveRpc(
      group,
      group.toLayer({ report: () => Effect.succeed("ready") })
    );

    let calls = 0;

    const busyOnce = fetchLayer(async (request) => {
      calls += 1;

      return calls === 1
        ? new Response(null, { status: 429, headers: { "retry-after": "0" } })
        : await server.handler(request);
    });

    await using rpc = createRpcQueryUtils(group, {
      layer: RpcClient.layerProtocolHttp({
        url: "http://test.local/rpc",
      }).pipe(
        Layer.provide([
          RpcSerialization.layerJson,
          busyOnce.pipe(withRetryAfter()),
        ])
      ),
    });

    await expect(rpc.report.call()).resolves.toBe("ready");
    expect(calls).toBe(2);
  });
});
