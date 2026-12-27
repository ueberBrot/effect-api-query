import { describe, it } from "@effect/vitest";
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
  createHttpApiQueryUtils,
  EffectHttpApiQueryEmptyStreamError,
} from "#effect-api-query";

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

describe("HTTP live queries", () => {
  it.effect(
    "reports declaration identity when an HTTP live stream completes without an event",
    () =>
      Effect.gen(function* reportEmptyHttpLiveStream() {
        const client = yield* HttpApiTest.groups(api, ["events"]);

        const http = createHttpApiQueryUtils(api, {
          client,
          keyPrefix: ["test"],
        });

        expect(http.events.watch).not.toHaveProperty("call");
        expect(http.events.watch).not.toHaveProperty("effect");

        const queryClient = yield* makeQueryClient({
          defaultOptions: { queries: { retry: false } },
        });

        yield* Effect.promise(async () => {
          const pending = queryClient.query(http.events.watch.liveOptions());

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
});
