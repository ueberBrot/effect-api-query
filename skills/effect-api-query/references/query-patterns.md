# Conditional reads, pages, and streams

## Reuse inferred operation types

Import the inference helpers from `@ueberbrot/effect-api-query` and apply them to a leaf.

| Helper | Representation |
| --- | --- |
| `InferInput<typeof rpc.users.read>` | RPC payload constructor input, including omitted constructor defaults |
| `InferInput<typeof http.users.read>` | Decoded HTTP request containers, with `FormData` for multipart payloads |
| `InferQueryData<typeof rpc.users.read>` | Cached ordinary query data, before `select` |
| `InferQueryData<typeof http.users.read, 'metadata'>` | Decoded data, status, and copied raw headers |
| `InferQueryData<typeof rpc.events.watch, 'streamed'>` | Ordered decoded stream elements |
| `InferQueryData<typeof rpc.events.watch, 'live'>` | Latest normalized query data |
| `InferQueryError<typeof rpc.users.read>` | Error type carried by the concrete query key |
| `InferDeclaredError<typeof rpc.users.read>` | Typed failure union that `getDeclaredError` returns |
| `InferMutationData<typeof rpc.users.write>` | Successful mutation value, preserving `undefined` |
| `InferMutationError<typeof rpc.users.write>` | Buffered mutation execution error type |

`'infinite'` gives `InfiniteData` with unknown page parameters. Use the options' tagged key to retain the parameter inferred from a mapper. Query and live views convert `undefined` to `null`. Accumulated elements and mutation data keep it.

Choose a supported view for `InferQueryData` or `InferQueryError`. Streams need explicit `'live'` or `'streamed'`. A branch or unsupported default view gives `never`. Runtime runner rejections can pass through outside the declared error union.

See [type inference](https://ueberbrot.github.io/effect-api-query/reference/type-inference/) for the view and input types.

## Conditional reads with React Query

If required input is missing, pass `input: skipToken` directly to query options. Keep it out of `call`, `effect`, `toStream`, and page mapper results. If input is valid and the query should run only on manual refetch, use `enabled: false`.

Builders encode the key at the call. Input that a payload class or Schema check rejects throws `EffectRpcQueryKeyError` or `EffectHttpApiQueryKeyError` during render, so the error reaches the error boundary instead of `query.error`. Pass `skipToken` until user input is valid.

This module creates the tree once, as in [RPC setup](rpc.md).

```ts
import { useQuery } from "@tanstack/react-query";
import { createRpcQueryUtils, skipToken } from "@ueberbrot/effect-api-query";
import { Layer, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { Rpc, RpcClient, RpcGroup, RpcSerialization } from "effect/rpc";

const UsersRpcs = RpcGroup.make(
  Rpc.make("users.get", {
    payload: { id: Schema.Int },
    success: Schema.Struct({ id: Schema.Int, name: Schema.String }),
  })
);

const OrdersRpcs = RpcGroup.make(
  Rpc.make("orders.list", {
    payload: { userId: Schema.Int },
    success: Schema.Array(Schema.Struct({ id: Schema.Int })),
  })
);

const AppRpcs = UsersRpcs.merge(OrdersRpcs);

const protocol = RpcClient.layerProtocolHttp({
  url: "http://localhost:3000/rpc",
}).pipe(Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer]));

const rpc = createRpcQueryUtils(AppRpcs, {
  keyPrefix: ["users-app"],
  layer: protocol,
});

export function useUser(id: number | undefined) {
  return useQuery(
    rpc.users.get.queryOptions({
      input: id === undefined ? skipToken : { id },
      staleTime: 30_000,
    })
  );
}
```

HTTP uses the same pattern with decoded input. Query, metadata, streamed, and live builders retain native options when skipped. Use the sentinel only as the `input` of an options builder for an operation that takes input. Supply real input before manual refetch. Use ordinary hooks because Suspense and prefetch-only hooks reject skipped options.

## Infinite queries

Map each page parameter to a complete input. The first mapped request sets the key. Include the same filters on each page. Key creation and execution both call the mapper, so keep it deterministic.

```ts
import { QueryClient } from "@tanstack/query-core";
import { createRpcQueryUtils } from "@ueberbrot/effect-api-query";
import { Schema } from "effect";
import { Rpc, RpcGroup, type RpcClient } from "effect/rpc";

export const catalog = RpcGroup.make(
  Rpc.make("items.page", {
    payload: { cursor: Schema.Int, category: Schema.String },
    success: Schema.Struct({
      items: Schema.Array(Schema.String),
      nextCursor: Schema.NullOr(Schema.Int),
    }),
  })
);

export async function loadPages(
  client: RpcClient.RpcClient<RpcGroup.Rpcs<typeof catalog>>,
  queryClient: QueryClient
) {
  const rpc = createRpcQueryUtils(catalog, {
    client,
    keyPrefix: ["catalog-app"],
  });
  return queryClient.infiniteQuery(
    rpc.items.page.infiniteOptions({
      initialPageParam: 0,
      input: (cursor) => ({ cursor, category: "books" }),
      getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    })
  );
}
```

Pass the options to `useInfiniteQuery`. For HTTP, return the decoded request, such as `{ query: { cursor, category: 'books' } }`. Use `infiniteKey` with the complete first input for exact cache access. To pause pagination, set `input: skipToken` on the options object.

## RPC streams

```ts
import { createRpcQueryUtils } from "@ueberbrot/effect-api-query";
import { Schema } from "effect";
import { Rpc, RpcGroup, type RpcClient } from "effect/rpc";

export const events = RpcGroup.make(
  Rpc.make("events.watch", {
    payload: { channel: Schema.String },
    success: Schema.String,
    stream: true,
  })
);

export function eventOptions(
  client: RpcClient.RpcClient<RpcGroup.Rpcs<typeof events>>
) {
  const rpc = createRpcQueryUtils(events, {
    client,
    keyPrefix: ["events-app"],
  });
  const input = { channel: "news" };
  const policy = { maxChunks: 100, refetchMode: "append" as const };
  return {
    history: rpc.events.watch.streamedOptions({
      input,
      ...policy,
    }),
    historyKey: rpc.events.watch.streamedKey({ input, ...policy }),
    latest: rpc.events.watch.liveOptions({ input }),
  };
}
```

For RPC streams over HTTP, provide `RpcSerialization.layerNdjson` on both the client and the server. `layerJson` holds the response until the stream ends, so an open stream stays pending without an error. Change both sides together: if they differ, even unary calls fail. WebSocket clients can keep `layerJson`.

Set `maxChunks` directly for each key and options builder, or configure `streamed`. Different retention bounds and refetch modes use distinct entries. Unbounded retention with reset keeps the original unlimited-history key.

Reuse the options' `queryKey` or call `streamedKey({ input, ...policy })`. For an inputless operation, use `streamedKey(policy)`. Include SSE decoder options for HTTP SSE. NDJSON uses its declaration's decoder limits.

Choose a refetch mode for accumulated history.

- `reset` clears cached data, including `initialData`, and sets the query to pending. A failure before the first emission leaves the cache without data. This is the default.
- `append` adds the new values to the cached sequence.
- `replace` keeps the old history until the new stream finishes successfully.

Set `publicationBatchSize` to a positive safe integer. The first event publishes immediately. Later values publish in order by batch. Completion or failure flushes a partial batch, except that `replace` publishes only on success. Cancellation discards pending events. Set `publicationMaxWaitMs` from 1 to 2,147,483,647 to flush a quiet batch from its oldest pending event. Omit it for count-only batching. Sizes above one change the key, and so does an explicit deadline with such a size. A size of one publishes every event at once, so its key omits the deadline.

Use `coalesceMs` only when each live emission is complete state. Use a whole number from 1 to 2,147,483,647 milliseconds. Each fetch publishes the first value immediately. The next value starts a fixed timer and subsequent values replace the pending snapshot. Completion or failure flushes it. Cancellation drops it and clears the timer. Scheduling can delay publication. Pass matching policy to `liveKey({ input, coalesceMs })` or `liveKey({ coalesceMs })` if inputless. Set `live.coalesceMs` to share this across keys and options. Omit the local value to inherit it. Pass `coalesceMs: undefined` to clear it. Explicit deadlines change the key. Pass the same local `sseOptions` for keys and options.

An empty unseeded accumulated stream resolves to `[]`. An empty append keeps existing history. Empty reset and replace finish with `[]`. A live query keeps its last value during a retry, refetch, or remount until the new stream emits. A live stream that completes before its first value raises the adapter's empty-stream error. Aborting before the first value follows native cancellation. Live keys, selectors, and initial data use the `null`-normalized type described in [type inference](#reuse-inferred-operation-types).

The first publication makes an initial fetch successful while fetching continues. Ordinary cancellation interrupts the stream. See [frameworks and hosts](frameworks-and-hosts.md) for Suspense limits. Imperative queries wait for stream completion. Hooks and observers see intermediate values. For server rendering, use [stream capture](hydration-and-ssr.md#capture-an-open-stream) to get a finite result and wait for local cleanup.

The adapter publishes through public Query Core cache operations. Native reads, writes, observers, and sharing policies address the same entry. Structural sharing can reuse references while writes still notify the cache. Each publication uses a new array. Keep the values unchanged. The history bound counts elements after publication. An oversized seed can remain until new data publishes. Set byte and transport limits separately.

### Choose a stream view

For complete state, use a live query. For ordered changes, use an accumulated streamed query. To change the producer's rate or sample events, transform the application stream.

An accumulated streamed query and a live query have separate keys and executions, so a screen that observes both opens two streams. For the latest value with recent history, use one accumulated streamed query and read its last element. In this fragment, `rpc` is the tree from the example above.

```ts
const feed = rpc.events.watch.streamedOptions({
  input: { channel: "news" },
  maxChunks: 20,
  select: (events) => ({ latest: events.at(-1), recent: events }),
});
```

`latest` is `undefined` until the first event. The default `publicationBatchSize` is one, so every event, including the first, publishes as it arrives, and `latest` changes as fast as a live query would.

### Keep staleTime off stream views

When the last observer of a stream view unmounts, the stream aborts and its cached data stays fresh for `staleTime`. A remount within `staleTime` shows that data without reconnecting and misses the events in between. A `query` policy on a tree or branch reaches only the `query` view, but QueryClient `defaultOptions` and `setQueryDefaults(rpc.key(), ...)` reach every view. Override `staleTime` at the stream leaf with `configureUtils`, or pass `staleTime: 0` to one `liveOptions` or `streamedOptions` call.

```ts
const watch = configureUtils(rpc.events.watch, {
  live: { staleTime: 0 },
  streamed: { staleTime: 0 },
});
```

## Recover an application-owned stream

Import `recoverStream` from `@ueberbrot/effect-api-query/advanced`. Call `recoverStream({ connect, cursor, retryDelay, ...hooks })` and return `leaf.toStream({ input })` from `connect`. The default accepts increasing nonnegative safe integers above `initialCursor ?? 0`. Each consumption has its own cursor. Keep resume state in `connect` so generated query input stays stable.

For opaque or structured cursors, supply `initialCursor` and `cursorPolicy: { accept(previous, next), isGap? }`. Define order and duplicate rules in `accept`. `isGap` runs for accepted events before advancement. Equality alone suppresses only the latest repeat. Decode and keep cursor objects unchanged. `StreamConnectionState<E, C>` carries the type. Hooks keep their inferred Effect requirements. See [reconnect streams](https://ueberbrot.github.io/effect-api-query/guides/reconnect-streams/).

`retryDelay(cause, attempt)` receives the full Cause after cleanup and a one-based retry count that resets after each accepted event. Return `undefined` to stop with that Cause. Pair `isReplayExpired` with `onReplayExpired` to refresh state and return a matching cursor. `onGap` runs before accepting a jump. `onState` reports local state. Keep authentication, replay storage, and acknowledgements in the app.

A refetch can start while the previous stream cleans up. Coordinate exclusive resources in the app and keep the client and runtime alive until local cleanup finishes.

## Trace stream consumption and cleanup

To trace every request, merge a telemetry Layer into the tree's `layer`: `Layer.merge(FetchHttpClient.layer, telemetry)`. For HTTP streams, pass the consumption span below through `transformResponse`.

In `Stream.unwrap`, acquire an `Effect.makeSpanScoped` span. Provide it as `Tracer.ParentSpan` for pulls. Record events and finalization on the captured span. Keep telemetry services alive through local cleanup.

A timeout, retry, span, or concurrency limit in a custom runner covers the whole stream. Attach a narrower policy to the stream.

Use the [stream tracing example](https://ueberbrot.github.io/effect-api-query/guides/trace-streams/) for HTTP SSE, OTLP, and snapshot cleanup. If the endpoint has decoded header wrappers, preserve them when transforming the response.

See [RPC builders](https://ueberbrot.github.io/effect-api-query/reference/generated-builders/) for options and [stream history](https://ueberbrot.github.io/effect-api-query/guides/choose-stream-history/) for retention and publication.

## Prepare a reused input

Call `prepareInput(leaf, input)` from `@ueberbrot/effect-api-query/advanced` once per input. Pass the handle to the same leaf or a configured copy for keys, `queryOptions`, `metadataOptions`, `liveOptions`, `streamedOptions`, or direct execution. Keep retained values unchanged. Other leaves and trees reject the handle. Use hydration codecs to transfer data.

Use the raw `InferInput` value for `prepareInput`, page mapper results, and mutation variables. That means payload constructor input for RPC or decoded request parts for HTTP. A handle or `skipToken` in those positions raises a `TypeError`. Check variables before calling `mutate` because TanStack runs `onMutate` before the generated mutation function checks them.

## Consume events without cache history

Run `Stream.runForEach(source, onEvent)` inside the app's Scope for notifications or invalidation without cache history. It awaits each event handler and stops on its failure. Add `Effect.onExit` for work after stream cleanup. Interrupt and await the Effect before disposing of the runtime. Add `recoverStream` upstream if replay is needed.
