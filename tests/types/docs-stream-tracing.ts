import { QueryClient } from "@tanstack/query-core";
import { createHttpApiQueryUtils } from "@ueberbrot/effect-api-query";
import { fetchStreamSnapshot } from "@ueberbrot/effect-api-query/advanced";
import { Effect, Layer, Stream, Tracer } from "effect";
import { FetchHttpClient } from "effect/http";

import { telemetry } from "./docs-request-tracing.ts";
import { feedApi } from "./docs-stream-tracing-contract.ts";

export const traceFeed = <A, E, R>(source: Stream.Stream<A, E, R>) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const span = yield* Effect.makeSpanScoped("events.watch.consume", {
        attributes: { "api.id": "feed-api", endpoint: "watch" },
      });
      return source.pipe(
        Stream.tap(() =>
          Effect.sync(() => span.attribute("feed.received", true))
        ),
        Stream.ensuring(
          Effect.sync(() => span.attribute("feed.cleanup", true))
        ),
        Stream.provideService(Tracer.ParentSpan, span)
      );
    })
  );

const traceDecodedResponse = (
  effect: Effect.Effect<unknown, unknown, unknown>
) =>
  effect.pipe(
    Effect.map((value) => (Stream.isStream(value) ? traceFeed(value) : value))
  );

const captureTracedFeed = async (baseUrl: string, signal: AbortSignal) => {
  await using http = createHttpApiQueryUtils(feedApi, {
    baseUrl,
    keyPrefix: ["feed-app"],
    layer: Layer.merge(FetchHttpClient.layer, telemetry),
    transformResponse: traceDecodedResponse,
  });
  return await fetchStreamSnapshot(
    new QueryClient(),
    http.events.watch.liveOptions({ retry: false }),
    { signal, timeoutMs: 5_000 }
  );
};
