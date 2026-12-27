import {
  exampleRpcGroup,
  operationSessionPath,
} from "@effect-api-query/contracts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpStatus from "effect/http/HttpStatus";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";

import type { Caller } from "./caller.ts";
import {
  anonymousCaller,
  makeCallerVerifier,
  VerifiedCaller,
} from "./caller.ts";
import { ExampleDomain } from "./domain.ts";
import {
  exampleHttpAuthorization,
  exampleHttpRoutes,
} from "./http-handlers.ts";
import { exampleRpcHandlersLayer } from "./rpc-handlers.ts";
import { makeRpcHttpEffect } from "./rpc-http.ts";
import { makeServerLocalRpcClient } from "./server-local-rpc.ts";
import { workflowRoutes } from "./workflow-handlers.ts";

export const maxRequestBodyBytes = 1024 * 1024;

const readRequestBody = async (
  request: Request
): Promise<Uint8Array<ArrayBuffer> | Response> => {
  if (request.body === null) {
    return new Uint8Array();
  }

  const reader = request.body.getReader();
  let body = new Uint8Array(0);
  let length = 0;

  const cancel = () => {
    void reader.cancel().catch(constVoid);
  };

  request.signal.addEventListener("abort", cancel, { once: true });

  try {
    while (true) {
      request.signal.throwIfAborted();
      // oxlint-disable-next-line eslint/no-await-in-loop
      const chunk = await reader.read();
      request.signal.throwIfAborted();

      if (chunk.done) {
        return length === body.byteLength ? body : body.slice(0, length);
      }

      if (chunk.value.byteLength > maxRequestBodyBytes - length) {
        cancel();

        return new Response(null, {
          status: HttpStatus.fromLiteral("PayloadTooLarge"),
        });
      }

      const required = length + chunk.value.byteLength;

      if (required > body.byteLength) {
        const capacity = Math.min(
          maxRequestBodyBytes,
          Math.max(required, body.byteLength * 2)
        );

        const expanded = new Uint8Array(capacity);
        expanded.set(body.subarray(0, length));
        body = expanded;
      }

      body.set(chunk.value, length);
      length += chunk.value.byteLength;
    }
  } catch {
    cancel();

    return new Response(null, { status: HttpStatus.fromLiteral("BadRequest") });
  } finally {
    request.signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
};

const withRequestBodyLimit =
  (
    handler: (
      request: Request,
      context: Context.Context<never>
    ) => Response | Promise<Response>
  ) =>
  async (
    request: Request,
    context: Context.Context<never>
  ): Promise<Response> => {
    const body = await readRequestBody(request);

    if (body instanceof Response) {
      return body;
    }

    return await handler(
      new Request(request.url, {
        body: request.body === null ? null : body,
        headers: request.headers,
        method: request.method,
        signal: request.signal,
      }),
      context
    );
  };

const makeWebHandler = Effect.fnUntraced(function* <E>(
  httpEffect: Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    E,
    Scope.Scope | HttpServerRequest.HttpServerRequest
  >
) {
  const runtimeContext = yield* Effect.context<Scope.Scope>();

  return withRequestBodyLimit(
    HttpEffect.toWebHandlerWith<
      Scope.Scope,
      Scope.Scope | HttpServerRequest.HttpServerRequest
    >(runtimeContext)(HttpMiddleware.logger(httpEffect))
  );
});

export interface ExampleHostOptions {
  readonly domainLayer?: Layer.Layer<ExampleDomain> | undefined;
  readonly writeToken?: string | undefined;
}

export const makeExampleHost = Effect.fn("ExampleServer.makeExampleHost")(
  function* ({
    domainLayer = ExampleDomain.layer,
    writeToken,
  }: ExampleHostOptions = {}) {
    const callers = makeCallerVerifier(writeToken, yield* Clock.Clock);
    const domainContext = yield* Layer.build(domainLayer);

    const handlersContext = yield* Layer.build(exampleRpcHandlersLayer).pipe(
      Effect.provide(domainContext)
    );

    const rpc = yield* makeRpcHttpEffect.pipe(
      Effect.provide(handlersContext),
      Effect.flatMap(makeWebHandler)
    );

    const http = yield* HttpRouter.toHttpEffect(
      Layer.mergeAll(exampleHttpRoutes, workflowRoutes).pipe(
        Layer.provide(
          Layer.mergeAll(
            HttpServer.layerServices,
            NodeFileSystem.layer,
            exampleHttpAuthorization
          )
        )
      )
    ).pipe(
      Effect.map(
        Effect.provide(Layer.mergeAll(NodeFileSystem.layer, Path.layer))
      ),
      Effect.flatMap(makeWebHandler),
      Effect.provide(domainContext)
    );

    const handle = async (
      request: Request,
      caller: Caller
    ): Promise<Response> => {
      const path = new URL(request.url).pathname;
      const context = Context.make(VerifiedCaller, caller);

      if ((path === "/rpc" || path === "/rpc/") && request.method === "POST") {
        return await rpc(request, context);
      }

      if (path.startsWith("/api/")) {
        const response = await http(request, context);

        if (path.startsWith("/api/diagnostics/")) {
          response.headers.set("cache-control", "no-store");
        }

        return response;
      }

      return new Response(null, { status: HttpStatus.fromLiteral("NotFound") });
    };

    const issueWriteSession = withRequestBodyLimit(callers.issueWriteSession);

    const issueOperationSession = withRequestBodyLimit(
      callers.issueOperationSession
    );

    const handleRequest = async (request: Request) => {
      if (request.method === "POST") {
        const path = new URL(request.url).pathname;

        if (path === "/api/demo-access") {
          return await issueWriteSession(request, Context.empty());
        }

        if (path === operationSessionPath) {
          return await issueOperationSession(request, Context.empty());
        }
      }

      return await handle(request, callers.verify(request));
    };

    const forRequest = (request?: Request) => {
      const caller =
        request === undefined ? anonymousCaller : callers.verify(request);

      const makeRpcClient = Effect.fn("ExampleServer.makeRequestRpcClient")(
        function* () {
          const requestScope = yield* Scope.Scope;

          const serverContext = handlersContext.pipe(
            Context.add(VerifiedCaller, caller),
            Context.add(Scope.Scope, requestScope)
          );

          return yield* makeServerLocalRpcClient(exampleRpcGroup).pipe(
            Effect.provideContext(serverContext)
          );
        }
      );

      return {
        makeRpcClient,
        fetch: async (input: RequestInfo | URL, init?: RequestInit) =>
          await handle(new Request(input, init), caller),
      };
    };

    return { handleRequest, forRequest };
  }
);

export type ExampleHost = Effect.Success<ReturnType<typeof makeExampleHost>>;
