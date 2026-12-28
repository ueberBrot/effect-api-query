---
title: Streaming
description: Cache accumulated or latest values from RPC streams and HTTP SSE or NDJSON.
---

Use an accumulated streamed query to cache events in order. Use a live query to cache only the latest value. Pass either to an ordinary query hook or a `QueryObserver`. Start with the utilities from the [RPC](/effect-api-query/getting-started/quick-start/) or [HTTP](/effect-api-query/getting-started/http-quick-start/) quick start.

## Stream RPCs over HTTP

RPC streams over HTTP need `RpcSerialization.layerNdjson` on the client and the server. The quick start uses `layerJson`, which sends a stream only after it ends, so an open stream leaves the query pending without an error.

```ts
import { createRpcQueryUtils } from "@ueberbrot/effect-api-query";
import { Layer, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { Rpc, RpcClient, RpcGroup, RpcSerialization } from "effect/rpc";

const FeedRpcs = RpcGroup.make(
  Rpc.make("diagnostics.stream", { success: Schema.String, stream: true })
);

const protocol = RpcClient.layerProtocolHttp({
  url: "http://localhost:3000/rpc",
}).pipe(Layer.provide([RpcSerialization.layerNdjson, FetchHttpClient.layer]));

const rpc = createRpcQueryUtils(FeedRpcs, { layer: protocol });
```

Change both sides together. If they differ, even unary calls to that endpoint fail. WebSocket clients can keep `layerJson`, because each message arrives on its own.

## Accumulate values

This inputless RPC emits strings. Use a finite history for a long-running feed.

```ts
const history = rpc.diagnostics.stream.streamedOptions({
  maxChunks: 100,
  refetchMode: "reset",
});
```

This SSE endpoint takes `query.channel` and emits strings. Set its parser limit separately from history retention.

```ts
const sseHistory = http.events.watch.streamedOptions({
  input: { query: { channel: "news" } },
  maxChunks: 100,
  sseOptions: { maxEventSize: 1024 * 1024 },
});
```

The first value makes the query successful while fetching continues. A finite `maxChunks` limits how many elements remain after each publication. Set it directly or through `configureUtils` under `streamed`. To keep every value, choose `"unbounded"`. The bound applies to cached elements. Configure byte limits and buffering separately.

Choose `reset` to start a new history, `append` to add to the existing history, or `replace` to publish after successful completion. An open replacement keeps showing the old history. An accumulated stream can succeed without emitting a value.

The default publication batch size is one, so the query publishes each event, including the first, as soon as it arrives. For a fast feed, set `publicationBatchSize` to publish groups of events. The first event still publishes immediately. See [batch publications](/effect-api-query/guides/choose-stream-history/#batch-accumulated-publications) for deadlines, failure, and cancellation.

## Keep the latest value

Use live options for the latest state.

```ts
const latest = rpc.diagnostics.stream.liveOptions();
const latestSse = http.events.watch.liveOptions({
  input: { query: { channel: "news" } },
  sseOptions: { maxEventSize: 1024 * 1024 },
});
```

Each emission replaces the cached value by default. To combine updates from complete snapshots, [set a coalescing interval](/effect-api-query/guides/choose-stream-history/#coalesce-complete-live-snapshots). Completion keeps the last value. During a retry, refetch, or remount, the query also keeps the last value until the new stream emits. `fetchStatus` cannot tell you about it, because it stays `fetching` while a stream is open. Show a reconnect with `failureCount > 0`, which returns to zero at the first new value, and a remount that fetches with `!isFetchedAfterMount`. A refetch has no such signal. TanStack Query counts the retries of one fetch together, also after a reconnect that worked, so `retry: 3` ends a stream at its fourth drop. For a stream that stays open for long, let `retry` decide from the error alone. Each invalidation or refetch restarts the stream. If they can arrive faster than the first value, pass `{ cancelRefetch: false }` to them. A live stream that completes before its first value raises an [empty-stream error](/effect-api-query/reference/errors/). Aborting before the first value follows native cancellation. Live queries convert `undefined` to `null`. Accumulated streams retain the original value. Their `failureCount` also returns to zero at the first new batch. A refetch with `replace` publishes one batch, when the stream completes.

## Show the latest value with recent history

`liveOptions` and `streamedOptions` create separate cache entries. Each entry runs its own stream execution, so a screen that uses both opens two streams. To show the latest value and recent history together, use one `streamedOptions` with `maxChunks` and read its last element.

```ts
const feed = rpc.diagnostics.stream.streamedOptions({
  maxChunks: 20,
  select: (events) => ({ latest: events.at(-1), recent: events }),
});
```

`latest` is `undefined` until the first event arrives. With the default publication batch size, `latest` changes as fast as a live query would.

## Keep staleTime off stream views

When the last observer of a stream view unmounts, the stream aborts. The cached data stays fresh for `staleTime`. If the component mounts again within `staleTime`, it shows the cached live value or history and does not reconnect. It misses the events that arrived in between. This is TanStack Query behavior.

Keep `staleTime` off `live` and `streamed` views. If a broader default sets it, override it at the stream leaf.

```ts
const freshLatest = rpc.diagnostics.stream.liveOptions({ staleTime: 0 });
```

To set the override once for the leaf, see [defaults and policies](/effect-api-query/guides/query-defaults/#keep-stream-views-connected).

## Consume NDJSON records

An endpoint with one `HttpApiSchema.StreamNdjson` success supports both views, including a declared `WithHeaders` wrapper. Effect parses and decodes each record. Acquire the client from the same declaration.

```ts
import { createHttpApiQueryUtils } from "@ueberbrot/effect-api-query";
import { Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";
import type { HttpApiClient } from "effect/http-api";

const recordsApi = HttpApi.make("records-api").add(
  HttpApiGroup.make("records").add(
    HttpApiEndpoint.get("watch", "/records", {
      success: HttpApiSchema.StreamNdjson({
        schema: Schema.Struct({ id: Schema.FiniteFromString }),
        maxElementBytes: "1 MiB",
      }),
    })
  )
);

function recordOptions(client: HttpApiClient.ForApi<typeof recordsApi>) {
  const http = createHttpApiQueryUtils(recordsApi, {
    client,
    keyPrefix: ["records-app"],
  });
  return {
    history: http.records.watch.streamedOptions({ maxChunks: 100 }),
    latest: http.records.watch.liveOptions(),
  };
}
```

Pass `history` or `latest` to a native observer or QueryClient. The wire record `{"id":"1"}` becomes `{ id: 1 }`. NDJSON follows the same query and cleanup rules as other decoded streams. Set `maxElementBytes` on the declaration. Use `sseOptions` only for SSE.

## Address and stop a view

Use the options' `queryKey` for exact cache access. Accumulated and live views have separate keys. History and SSE decoder settings can also affect the key. The endpoint prefix matches every view.

Native reads, writes, observers, and structural-sharing overrides use the same Query Core cache.

Cancellation interrupts the stream. Your app controls reconnection, resume, and disposal. TanStack Query's retry limit covers the whole life of a stream: received values do not reset it. If the server supports replay, see [reconnect streams](/effect-api-query/guides/reconnect-streams/). If old and new streams share a resource, see [local cleanup](/effect-api-query/guides/cancellation/#release-resources-after-local-cleanup) before replacing it.

`sseOptions.maxEventSize` limits pending parser text in JavaScript string code units. It defaults to 10 × 1024 × 1024. Put declared resume headers in `input.headers`.

If the SSE declaration accepts named events without a `data:` line, set `sseOptions.dispatchEmptyNamedEvents` to `true` to emit them. The default is `false`. Each setting has a different key.

See [stream history](/effect-api-query/guides/choose-stream-history/) for retention and buffering, [stream snapshots](/effect-api-query/guides/stream-snapshots/) for server captures, and [client lifecycle](/effect-api-query/concepts/client-lifecycle/) for cleanup.
