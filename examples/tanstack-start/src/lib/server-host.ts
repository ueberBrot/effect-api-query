import "@tanstack/react-start/server-only";
import { makeExampleHost } from "@effect-api-query/server/web-handler";
import type { ExampleHost } from "@effect-api-query/server/web-handler";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";

import { reportCleanupFailure } from "./application.ts";
import { startServerApplication } from "./server-application.ts";

const scope = Scope.makeUnsafe();

let host: Promise<ExampleHost> | undefined;

if (import.meta.hot !== undefined) {
  const close = () => {
    void reportCleanupFailure(Effect.runPromise(Scope.close(scope, Exit.void)));
  };

  import.meta.hot.dispose(close);
  import.meta.hot.on("vite:beforeFullReload", close);
}

export const getExampleHost = async () => {
  host ??= Effect.runPromise(
    makeExampleHost({ writeToken: process.env["EXAMPLE_WRITE_TOKEN"] }).pipe(
      Scope.provide(scope)
    )
  );

  return await host;
};

export const startRequestApplication = async (request: Request) =>
  await startServerApplication({
    host: await getExampleHost(),
    request,
  });
