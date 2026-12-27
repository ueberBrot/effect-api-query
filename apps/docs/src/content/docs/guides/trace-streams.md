---
title: Trace Stream Consumption
description: Trace every request, and keep an application span open through HTTP SSE pulls and asynchronous iterator cleanup.
---

Merge a telemetry Layer into the tree's `layer` to trace every request. A request span does not cover the pulls and cleanup of a stream, so give each stream its own span.

## Trace every request

Save this as `api.ts`. Set `url` to the traces endpoint of your collector. `AppApi` is the contract from the [HTTP quick start](/effect-api-query/getting-started/http-quick-start/).

```ts
import { createHttpApiQueryUtils } from "@ueberbrot/effect-api-query";
import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { OtlpSerialization, OtlpTracer } from "effect/observability";

import { AppApi } from "./http-contract.ts";

export const telemetry = OtlpTracer.layer({
  url: "http://localhost:4318/v1/traces",
  resource: { serviceName: "users-browser" },
}).pipe(Layer.provide([OtlpSerialization.layerJson, FetchHttpClient.layer]));

export const http = createHttpApiQueryUtils(AppApi, {
  baseUrl: "http://localhost:3000",
  layer: Layer.merge(FetchHttpClient.layer, telemetry),
});
```

Effect's HTTP client opens one span for each request, and the Layer exports it. If you run this in a browser, allow your app's origin on the collector.

## Define the shared feed contract

Save the declaration as `feed-contract.ts` and import it on both sides of `GET /events`.

```ts
import { Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";

export const feedApi = HttpApi.make("feed-api").add(
  HttpApiGroup.make("events").add(
    HttpApiEndpoint.get("watch", "/events", {
      success: HttpApiSchema.StreamSse({ data: Schema.String }),
    })
  )
);
```

## Attach a span to the decoded stream

In `trace-feed.ts`, wrap decoded streams and pass other responses through. HttpApiClient applies this transformation before it wraps the response in the requested mode. If your API declares decoded response headers, preserve their wrapper.

```ts
import { QueryClient } from "@tanstack/query-core";
import { createHttpApiQueryUtils } from "@ueberbrot/effect-api-query";
import { fetchStreamSnapshot } from "@ueberbrot/effect-api-query/advanced";
import { Effect, Layer, Stream, Tracer } from "effect";
import { FetchHttpClient } from "effect/http";

import { telemetry } from "./api.ts";
import { feedApi } from "./feed-contract.ts";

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
```

`Stream.unwrap` opens the scoped span when consumption starts. Its ParentSpan places pull work under that span. The finalizer updates the captured span directly, then the span closes after local cleanup. This includes asynchronous cancellation cleanup.

The span records the declared API and endpoint, receipt, and cleanup. Keep emitted data, request input, and credentials out of these attributes.

## Pass the transformation to the tree

In `trace-feed.ts`, pass the transformation as `transformResponse`. The snapshot helper captures one live value, interrupts the stream, and waits for cleanup. Then `await using` disposes of the tree, which exports the remaining spans.

```ts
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
```

The same response transformation works for both accumulated and live SSE.

For RPC, wrap the stream in your client and transport integration. Preserve the flat client's request options and queue modes. Configure Effect RPC's native client spans during acquisition.

For an open feed, dispose of the tree only after the stream finalizer finishes. `cancelQueries` can settle first. See [stream snapshots](/effect-api-query/guides/stream-snapshots/) for finite capture and [client lifecycle](/effect-api-query/concepts/client-lifecycle/) for ongoing feeds.
