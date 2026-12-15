import "@tanstack/react-start/server-only";
import { makeExampleHost } from "@effect-api-query/server/web-handler";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";

import { reportCleanupFailure } from "./application.ts";
import { startServerApplication } from "./server-application.ts";

const scope = Scope.makeUnsafe();

const host = Effect.runPromise(
  makeExampleHost(process.env["EXAMPLE_WRITE_TOKEN"]).pipe(Scope.provide(scope))
);

let disposal: Promise<void> | undefined;

if (import.meta.hot !== undefined) {
  import.meta.hot.dispose(() => {
    disposal ??= Effect.runPromise(Scope.close(scope, Exit.void));
    void reportCleanupFailure(disposal);
  });
}

export const getExampleHost = async () => await host;

export const startRequestApplication = async (request: Request) =>
  await startServerApplication({
    host: await host,
    request,
  });
