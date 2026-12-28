---
title: WebSocket clients
description: Run RPC queries and streams over one shared WebSocket connection.
---

Pass a WebSocket protocol Layer to `createRpcQueryUtils`. The tree opens one connection on the first request and shares it between all its queries, streams, and mutations. Each request has its own key, and you can cancel it independently.

## Connect

This code replaces the HTTP protocol in the [RPC quick start](/effect-api-query/getting-started/quick-start/#create-the-utilities). Change the URL to your server.

```ts
import { createRpcQueryUtils } from "@ueberbrot/effect-api-query";
import { Layer } from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";

import { AppRpcs } from "./rpc-contract.ts";

const protocol = RpcClient.layerProtocolSocket().pipe(
  Layer.provide([
    RpcSerialization.layerJson,
    Socket.layerWebSocket("ws://localhost:3000/rpc"),
  ]),
  Layer.provide(Socket.layerWebSocketConstructorGlobal)
);

export const rpc = createRpcQueryUtils(AppRpcs, { layer: protocol });
```

`Socket.layerWebSocketConstructorGlobal` uses the global `WebSocket` of the browser. To send handshake headers from Node, use `NodeSocket.layerWebSocketConstructor` from `@effect/platform-node` instead.

The server uses `RpcServer.toHttpEffectWebsocket` with the same RPC group and serialization.

## Recover from a lost connection

The protocol opens a new connection by itself. Requests that were open when the connection broke fail with an `RpcClientError`, and TanStack Query decides whether to start them again. `retryExecutionError()` retries this error up to three times.

TanStack Query counts these retries over the whole life of a stream, also after new values arrive. With the default limit, the fourth lost connection stops the stream with an error. An outage that is longer than the three retries stops it too. For a stream that must stay open, remove the limit. Here `values.watch` stands for a streaming RPC of your contract, and `input` for its payload. Import `retryExecutionError` from `@ueberbrot/effect-api-query`.

```ts
const live = rpc.values.watch.liveOptions({
  input,
  retry: retryExecutionError({ maxRetries: Number.POSITIVE_INFINITY }),
  retryDelay: 1000,
});
```

Without `retryDelay`, the delay doubles after each lost connection, up to 30 seconds, and new values do not reset it. A retry starts a new stream. Values that the server sent in between are lost. To resume after the last accepted event, see [reconnect streams](/effect-api-query/guides/reconnect-streams/).

## Read and capture stream data

Use `queryOptions` for unary reads and ordinary observers for `streamedOptions` or `liveOptions`. The first value succeeds while `fetchStatus` remains `fetching`.

In a server loader, await `fetchStreamSnapshot(queryClient, options, controls)` before disposal. The [snapshot example](https://github.com/ueberBrot/effect-api-query/blob/main/tests/fixtures/docs-websocket-use.ts) shows concurrent reads, both stream views, and disposal. See [stream snapshots](/effect-api-query/guides/stream-snapshots/) for exclusive capture. Set `maxChunks` for cached history and `rpcOptions.streamBufferSize` for the transport queue.

## Cancel and close

Cancel one stream with `cancelQueries({ queryKey: options.queryKey, exact: true })`. Other requests keep using the connection. If the stream already published data, TanStack can settle the canceled query promise successfully with cached data.

`rpc.dispose()` stops the streams, waits for running mutations, and closes the connection. In a browser app, you rarely need it. See [when to call dispose()](/effect-api-query/concepts/client-lifecycle/#when-to-call-dispose). When the user or tenant changes, [replace the tree](/effect-api-query/guides/switch-cache-owners/#switch-a-layer-owned-tree). The new tree opens its own connection.

## Use a connection that your app owns

If your app also calls the RPC client directly, or already manages the socket in a Scope, pass a ready `client` instead of a Layer. The [acquisition example](https://github.com/ueberBrot/effect-api-query/blob/main/tests/fixtures/socket-client.ts) acquires the socket, protocol, client, and QueryClient in one Scope. Its finalizer cancels queries and clears the cache before the client and socket close. Call `application.dispose` before you dispose of the server or enclosing runtime.

## Interpret cancellation and failures

The transport forwards an interruption to the server. Tests observe cooperative handler finalizers for both views. Closing the socket immediately can race delivery of the interrupt. Use a domain acknowledgement if you need to know when server cleanup finishes.

An independent server interruption becomes `EffectRpcQueryError`. Its Cause is the value the ready client received. Serialization can change the original server representation. A failed stream leaves already published data alongside its error.

Use compatible stream success Schemas on both ends. A chunk that fails decoding ends that request.

To stop domain work, use an [explicit cancellation operation](/effect-api-query/guides/cancellation/). Use compensation to reverse a completed write.
