import { randomUUID } from "node:crypto";

import { startExampleRpcServer } from "@effect-api-query/server";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";

import { ExampleDomain } from "../../src/domain.ts";

export const startExampleServerFixture = Effect.fn("startExampleServerFixture")(
  function* startFixture() {
    const scope = yield* Scope.Scope;
    const context = yield* Layer.buildWithScope(ExampleDomain.layer, scope);

    const { users, diagnostics, commands } = Context.get(
      context,
      ExampleDomain
    );

    const writeToken = randomUUID();

    const server = yield* startExampleRpcServer({
      writeToken,
      domainLayer: Layer.succeedContext(context),
    });

    return {
      server,
      writeToken,
      seed: users.seed,
      reset: Effect.gen(function* resetFixture() {
        yield* commands.reset;
        yield* diagnostics.reset;
        yield* users.reset;
      }),
    };
  }
);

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
