import { randomUUID } from "node:crypto";

import { exampleHttpApi } from "@effect-api-query/contracts";
import { makeExampleRpcClient } from "@effect-api-query/contracts/client";
import { startExampleRpcServer } from "@effect-api-query/server";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";

import { ExampleDomain } from "../../src/domain.ts";
import type { ExampleHost } from "../../src/web-handler.ts";

export const startExampleServerFixture = Effect.fn("startExampleServerFixture")(
  function* startFixture() {
    const scope = yield* Scope.Scope;
    const context = yield* Layer.buildWithScope(ExampleDomain.layer, scope);

    const { users } = Context.get(context, ExampleDomain);

    const writeToken = randomUUID();

    const server = yield* startExampleRpcServer({
      writeToken,
      domainLayer: Layer.succeedContext(context),
    });

    return {
      server,
      writeToken,
      seed: users.seed,
    };
  }
);

export const startDirectoryClients = Effect.fnUntraced(
  function* startDirectoryClients() {
    const fixture = yield* startExampleServerFixture();
    const rpc = yield* makeExampleRpcClient(fixture.server.rpcUrl);

    const http = yield* HttpApiClient.make(exampleHttpApi, {
      baseUrl: fixture.server.url,
    }).pipe(Effect.provide(FetchHttpClient.layer));

    return { ...fixture, rpc, http };
  }
);

export const withRpcClientFinalizer = (
  host: ExampleHost,
  finalizer: Effect.Effect<void>
): ExampleHost => ({
  ...host,
  forRequest: (request) => {
    const local = host.forRequest(request);

    return {
      ...local,
      makeRpcClient: () =>
        Effect.addFinalizer(() => finalizer).pipe(
          Effect.andThen(local.makeRpcClient())
        ),
    };
  },
});

export const startScoped = async <A extends object, E>(
  start: Effect.Effect<A, E, Scope.Scope>
): Promise<A & AsyncDisposable> => {
  const scope = await Effect.runPromise(Scope.make());

  const close = async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  };

  try {
    const value = await Effect.runPromise(start.pipe(Scope.provide(scope)));

    return { ...value, [Symbol.asyncDispose]: close };
  } catch (error) {
    await close();
    throw error;
  }
};
