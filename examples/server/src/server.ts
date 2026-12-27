import { createServer } from "node:http";
import { isIPv6 } from "node:net";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as Effect from "effect/Effect";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpStatus from "effect/http/HttpStatus";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { TaggedError as taggedErrorClass } from "effect/Schema";

import { makeExampleHost, maxRequestBodyBytes } from "./web-handler.ts";
import type { ExampleHostOptions } from "./web-handler.ts";

class ExampleRpcServerError extends taggedErrorClass<
  ExampleRpcServerError,
  { readonly brand: unique symbol }
>()("ExampleRpcServerError", {
  cause: Schema.Defect(),
  message: Schema.String,
}) {}

const isCorsOriginList = Schema.is(
  Schema.Array(
    Schema.String.check(
      Schema.makeFilter((origin: string) => {
        const url = URL.parse(origin);

        return (
          url !== null &&
          (url.protocol === "http:" || url.protocol === "https:") &&
          url.origin === origin
        );
      })
    )
  )
);

export interface StartExampleRpcServerOptions extends ExampleHostOptions {
  readonly allowedOrigins?: readonly string[];
  readonly host?: string;
  readonly port?: number;
}

export const startExampleRpcServer = Effect.fn(
  "ExampleRpc.startExampleRpcServer"
)((options: StartExampleRpcServerOptions = {}) =>
  Effect.gen(function* () {
    const host = options.host ?? "127.0.0.1";
    const origins = options.allowedOrigins ?? [];

    if (!isCorsOriginList(origins)) {
      return yield* new ExampleRpcServerError({
        cause: undefined,
        message: "Example RPC server requires serialized HTTP(S) CORS origins",
      });
    }

    const { handleRequest } = yield* makeExampleHost(options);

    const nodeServer = createServer();

    const server = yield* NodeHttpServer.make(() => nodeServer, {
      disablePreemptiveShutdown: true,
      host,
      port: options.port ?? 0,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ExampleRpcServerError({
            cause,
            message: "Example RPC server failed to listen",
          })
      )
    );

    if (server.address._tag === "UnixPathAddress") {
      return yield* new ExampleRpcServerError({
        cause: server.address,
        message: "Example RPC server did not bind a TCP address",
      });
    }

    const api = HttpEffect.fromWebHandler(handleRequest).pipe(
      Effect.interruptible
    );

    const app = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;

      const url = HttpServerRequest.toURL(
        request.modify({ url: request.originalUrl })
      );

      if (
        Option.isNone(url) ||
        url.value.username !== "" ||
        url.value.password !== ""
      ) {
        return HttpServerResponse.empty({
          status: HttpStatus.fromLiteral("BadRequest"),
        });
      }

      return request.method !== "GET" &&
        request.method !== "HEAD" &&
        Number(request.headers["content-length"]) > maxRequestBodyBytes
        ? HttpServerResponse.empty({
            headers: { "cache-control": "no-store" },
            status: HttpStatus.fromLiteral("PayloadTooLarge"),
          })
        : yield* api;
    });

    yield* server.serve(
      origins.length === 0
        ? app
        : HttpMiddleware.cors({
            allowedOrigins: (origin) => origins.includes(origin),
            allowedMethods: ["GET", "POST", "DELETE"],
            exposedHeaders: ["etag"],
          })(app)
    );
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        nodeServer.closeAllConnections();
      })
    );

    const { port } = server.address;
    const urlHost = isIPv6(host) ? `[${host}]` : host;
    const url = `http://${urlHost}:${String(port)}`;

    return {
      host,
      port,
      httpApiUrl: `${url}/api`,
      rpcUrl: `${url}/rpc`,
      url,
    };
  }).pipe(Effect.uninterruptible)
);
