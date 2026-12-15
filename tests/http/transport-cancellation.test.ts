import { createServer } from "node:http";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { CancelledError } from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { createHttpApiQueryUtils } from "#effect-api-query";
import type { RunPromiseExit } from "#effect-api-query";

import { captureFailure } from "../fixtures/async";
import { makeQueryClient } from "../fixtures/query-cache";

const Api = HttpApi.make("transport").add(
  HttpApiGroup.make("pages").add(
    HttpApiEndpoint.get("read", "/pages/:page", {
      params: { page: Schema.FiniteFromString },
      success: Schema.String,
    })
  )
);

describe("HTTP transport cancellation", () => {
  it.each(["query", "later page"] as const)(
    "interrupts a %s and closes its real HTTP request",
    async (mode) => {
      await Effect.runPromise(
        Effect.gen(function* cancelHttpRequest() {
          const requestReceived = yield* Deferred.make<boolean>();
          const requestDisconnected = yield* Deferred.make<boolean>();
          const interruption = yield* Deferred.make<Cause.Cause<unknown>>();
          const context = yield* Effect.context();
          const runSync = Effect.runSyncWith(context);
          const runExit = Effect.runPromiseExitWith(context);
          const paths: string[] = [];

          const server = createServer((request, response) => {
            paths.push(request.url ?? "");

            if (request.url === "/pages/0") {
              response.setHeader("content-type", "application/json");
              response.end(JSON.stringify("first"));

              return;
            }

            response.on("close", () => {
              runSync(Deferred.succeed(requestDisconnected, true));
            });
            runSync(Deferred.succeed(requestReceived, true));
          });

          yield* NodeHttpServer.make(() => server, {
            host: "127.0.0.1",
            port: 0,
            disablePreemptiveShutdown: true,
          });
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              server.closeAllConnections();
            })
          );
          const address = server.address();

          if (address === null || Predicate.isString(address)) {
            throw new Error("Expected TCP address");
          }

          const queryClient = yield* makeQueryClient();

          const client = yield* HttpApiClient.make(Api, {
            baseUrl: `http://127.0.0.1:${address.port}`,
          }).pipe(Effect.provide(FetchHttpClient.layer));

          let requestSignal: AbortSignal | undefined;

          const runPromiseExit: RunPromiseExit = async (effect, options) => {
            requestSignal = options?.signal;
            const exit = await runExit(effect, options);

            if (Exit.isFailure(exit)) {
              runSync(Deferred.succeed(interruption, exit.cause));
            }

            return exit;
          };

          const utils = createHttpApiQueryUtils(Api, {
            client,
            keyPrefix: ["test"],
            runtime: runPromiseExit,
          });

          const pending =
            mode === "query"
              ? queryClient.query(
                  utils.pages.read.queryOptions({
                    input: { params: { page: 1 } },
                  })
                )
              : queryClient.infiniteQuery({
                  ...utils.pages.read.infiniteOptions({
                    initialPageParam: 0,
                    input: (page) => ({ params: { page } }),
                    getNextPageParam: (_last, _pages, page) => page + 1,
                  }),
                  pages: 2,
                });

          const result = captureFailure(pending);
          yield* Deferred.await(requestReceived);
          expect(requestSignal?.aborted).toBe(false);
          yield* Effect.promise(async () => {
            await queryClient.cancelQueries({
              queryKey: utils.pages.read.key(),
            });
          });
          yield* Effect.promise(async () => {
            await expect(result).resolves.toBeInstanceOf(CancelledError);
          });
          expect(requestSignal?.aborted).toBe(true);
          expect(Cause.hasInterrupts(yield* Deferred.await(interruption))).toBe(
            true
          );
          yield* Deferred.await(requestDisconnected);
          expect({ paths, fetching: queryClient.isFetching() }).toStrictEqual({
            paths: mode === "query" ? ["/pages/1"] : ["/pages/0", "/pages/1"],
            fetching: 0,
          });
        }).pipe(Effect.scoped)
      );
    }
  );
});
