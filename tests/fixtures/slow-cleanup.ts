import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { createHttpApiQueryUtils } from "#effect-api-query";

import { gate } from "./async";

const reportsApi = HttpApi.make("slow-cleanup").add(
  HttpApiGroup.make("reports").add(
    HttpApiEndpoint.get("read", "/read", { success: Schema.String }),
    HttpApiEndpoint.get("watch", "/watch", {
      success: HttpApiSchema.StreamSse({ data: Schema.Finite }),
    })
  )
);

export const makeSlowCleanupUtils = (
  record: (event: "opened" | "cleaned" | "closed") => void,
  onRequest: () => void = Function.constVoid
) => {
  const entered = gate();
  const released = gate();

  const clean = async () => {
    await released.promise;
    record("cleaned");
  };

  const enter = () => {
    entered.open();
    onRequest();
  };

  const hang = Effect.sync(enter).pipe(
    Effect.andThen(Effect.never),
    Effect.onInterrupt(() => Effect.promise(clean))
  );

  const client = HttpClient.make((request) =>
    request.url.endsWith("/watch")
      ? Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(
              new ReadableStream<Uint8Array>({
                pull: async () => {
                  enter();
                  await released.promise;
                },
                cancel: clean,
              }),
              { headers: { "content-type": "text/event-stream" } }
            )
          )
        )
      : hang
  );

  const http = createHttpApiQueryUtils(reportsApi, {
    baseUrl: "http://test.local",
    layer: Layer.effect(
      HttpClient.HttpClient,
      Effect.acquireRelease(
        Effect.sync(() => {
          record("opened");

          return client;
        }),
        () =>
          Effect.sync(() => {
            record("closed");
          })
      )
    ),
  });

  return { entered, released, http };
};
