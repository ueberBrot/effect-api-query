import { describe, it } from "@effect/vitest";
import { CancelledError } from "@tanstack/query-core";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as HttpApiTest from "effect/http-api/HttpApiTest";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { expect } from "vite-plus/test";

import {
  configureUtils,
  createHttpApiQueryUtils,
  EffectHttpApiQueryEmptyStreamError,
} from "#effect-api-query";

import { captureFailure } from "../fixtures/async";
import { makeQueryClient } from "../fixtures/query-cache";

const api = HttpApi.make("empty-live").add(
  HttpApiGroup.make("events").add(
    HttpApiEndpoint.get("watch", "/watch", {
      success: HttpApiSchema.StreamSse({ data: Schema.Finite }),
    })
  )
);

const handlers = HttpApiBuilder.group(api, "events", (group) =>
  group.handle("watch", () => Effect.succeed(Stream.empty))
);

describe.each([
  { label: "uncoalesced", coalesceMs: undefined },
  { label: "coalesced", coalesceMs: 100 },
] as const)("HTTP live queries ($label)", ({ coalesceMs }) => {
  it.effect(
    "reports declaration identity when an HTTP live stream completes without an event",
    () =>
      Effect.gen(function* reportEmptyHttpLiveStream() {
        const client = yield* HttpApiTest.groups(api, ["events"]);

        const http = createHttpApiQueryUtils(api, {
          client,
          keyPrefix: ["test", coalesceMs ?? "none"],
        });

        expect(http.events.watch).not.toHaveProperty("call");
        expect(http.events.watch).not.toHaveProperty("effect");

        const queryClient = yield* makeQueryClient({
          defaultOptions: { queries: { retry: false } },
        });

        yield* Effect.promise(async () => {
          const pending = queryClient.query(
            http.events.watch.liveOptions(
              coalesceMs === undefined ? undefined : { coalesceMs }
            )
          );

          await expect(pending).rejects.toBeInstanceOf(
            EffectHttpApiQueryEmptyStreamError
          );
          await expect(pending).rejects.toMatchObject({
            _tag: "EffectHttpApiQueryEmptyStreamError",
            apiId: "empty-live",
            groupId: "events",
            endpoint: "watch",
            method: "GET",
            operation: "live",
          });
        });
      }).pipe(
        Effect.provide(Layer.mergeAll(handlers, HttpServer.layerServices)),
        Effect.scoped
      )
  );

  it.effect(
    "settles cleanly when aborted before its first emission without throwing an empty-stream error",
    () =>
      Effect.gen(function* abortHttpLiveBeforeFirstEmission() {
        const started = yield* Deferred.make<boolean>();
        const finalized = yield* Deferred.make<boolean>();

        const pendingHandlers = HttpApiBuilder.group(api, "events", (group) =>
          group.handle("watch", () =>
            Effect.succeed(
              Stream.fromEffect(
                Deferred.succeed(started, true).pipe(
                  Effect.andThen(Effect.never)
                )
              ).pipe(Stream.ensuring(Deferred.succeed(finalized, true)))
            )
          )
        );

        const client = yield* HttpApiTest.groups(api, ["events"]).pipe(
          Effect.provide(
            Layer.mergeAll(pendingHandlers, HttpServer.layerServices)
          )
        );

        let executionError: unknown;
        const executionDone = yield* Deferred.make<boolean>();
        const runPromise = Effect.runPromiseWith(yield* Effect.context());

        const http = configureUtils(
          createHttpApiQueryUtils(api, {
            client,
            keyPrefix: ["abort-http-live", coalesceMs ?? "none"],
          }),
          {
            live: {
              interceptors: [
                async ({ next }) => {
                  try {
                    return await next();
                  } catch (error) {
                    executionError = error;
                    throw error;
                  } finally {
                    await runPromise(Deferred.succeed(executionDone, true));
                  }
                },
              ],
            },
          }
        );

        const queryClient = yield* makeQueryClient({
          defaultOptions: { queries: { retry: false } },
        });

        const options = http.events.watch.liveOptions(
          coalesceMs === undefined ? undefined : { coalesceMs }
        );

        const pending = queryClient.query(options);
        yield* Deferred.await(started);
        yield* Effect.promise(async () => {
          await queryClient.cancelQueries({ queryKey: options.queryKey });
        });

        const queryError = yield* Effect.promise(
          async () => await captureFailure(pending)
        );

        yield* Deferred.await(finalized);
        yield* Deferred.await(executionDone);
        expect(queryError).toBeInstanceOf(CancelledError);
        expect(executionError).toBeUndefined();
        expect(queryClient.getQueryData(options.queryKey)).toBeUndefined();
      }).pipe(Effect.scoped)
  );
});
