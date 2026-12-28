---
title: Integrations
description: Connect generated Core options to native framework, router, server-rendering, and transport APIs.
---

Pass generated options to your framework's TanStack Query hooks, a QueryClient, or a router loader. Start with the guide for your framework.

## Connect a native consumer

| Integration | Adapter-specific guidance |
| --- | --- |
| [React Query](/effect-api-query/guides/react-query/) | Minimal app with a Layer-owned tree, typed error messages, and per-user owners |
| [Suspense](/effect-api-query/guides/suspense-and-recovery/) | Boundary reset, cached refetch failures, parallel reads, and native cancellation limits |
| [Vue](/effect-api-query/guides/vue-query/) | Computed options, bounded hook inference, and Vue's `enabled` getter |
| [Solid](/effect-api-query/guides/solid-query/) | Accessors and defined initial-data overloads |
| [Svelte](/effect-api-query/guides/svelte-query/) | Reactive accessors and Svelte declaration resolution |
| [Angular](/effect-api-query/guides/angular-query/) | Signal accessors, injection context, and skipped-query result types |
| [Router and Start](/effect-api-query/guides/tanstack-start/) | Shared loader/component options and independent SSR resources |
| [Next.js App Router](/effect-api-query/guides/nextjs/) | Server Component prefetch, `dehydrateQueries`, and the `HydrateQueries` component |

For provider and rendering details specific to your framework, use its TanStack Query documentation.

## Create the utilities once

Create `rpc` once per cache owner, in its own module such as `api.ts`. Pass a Layer that provides the RPC protocol. The first query builds the Effect client from this Layer. In a browser app with one user, the client stays open while the app runs, so it needs no cleanup code.

```ts
import { createRpcQueryUtils } from "@ueberbrot/effect-api-query";
import { Layer } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";

import { AppRpcs } from "./contract.ts";

const protocol = RpcClient.layerProtocolHttp({ url: "/rpc" }).pipe(
  Layer.updateService(HttpClient.HttpClient, HttpClient.filterStatusOk),
  Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer])
);

export const rpc = createRpcQueryUtils(AppRpcs, { layer: protocol });
```

For an HTTP API, call `createHttpApiQueryUtils(AppApi, { layer: FetchHttpClient.layer, baseUrl: "/" })` instead. Components import `rpc` from `api.ts`. See [when to call dispose()](/effect-api-query/concepts/client-lifecycle/#when-to-call-dispose) for user switches, tests, server shutdown, and hot reload.

## Rebuild options at the reactive boundary

If an input depends on state, call the builder during React render or inside the framework's computed value or accessor.

Keep [captured input](/effect-api-query/concepts/data-normalization/#keep-captured-inputs-unchanged) unchanged while options can run. Build new options with new input. Mutations receive fresh variables when they run. Rebuild mutation options if their callbacks or settings depend on state.

## Own the cache and client lifetime

Give the framework provider or router the QueryClient you use for the cache. Keep your Query wrapper and app on one resolved Query Core version. See [compatibility](/effect-api-query/reference/compatibility-and-limits/) for tested combinations.

Changing input or removing a component detaches its observer. An abort-aware stream can stop when the last ordinary observer leaves. The ready client determines whether the transport stops too. TanStack's Suspense hooks have their own cancellation limits.

For a Layer-owned tree, stop consumers and await `dispose()`. It [settles running work](/effect-api-query/concepts/client-lifecycle/#what-dispose-does) and closes the client. Clear the cache if you do not use it again. With a ready client, stop consumers and cancel queries first. Wait for local finalizers and accepted mutations, clear the cache, and then release your client and runtime. See [client lifecycle](/effect-api-query/concepts/client-lifecycle/) for cleanup and [switch cache owners](/effect-api-query/guides/switch-cache-owners/) for identity changes.

## Server rendering and hydration

Give each server request a fresh QueryClient. A module-level utility tree can serve every request when its Layer holds no per-user credentials. Otherwise, [create a tree per request](/effect-api-query/concepts/client-lifecycle/#create-a-tree-for-each-server-request). The browser has its own QueryClient and tree. Use equivalent inputs and prefixes to address the same keys on both sides.

To transfer data, use `dehydrateQueries` and `hydrateQueries` with a contract registry. See [hydrate unary data](/effect-api-query/guides/hydrate-unary-data/) and the [Next.js guide](/effect-api-query/guides/nextjs/). For pages, metadata, and streams, use [view codecs](/effect-api-query/guides/hydrate-query-views/). Use a [stream snapshot](/effect-api-query/guides/stream-snapshots/) to wait for data and local cleanup before disposing of a request.

## Configure the client and host

Provide transport, authentication, and services in the Layer, or set them up on a ready client before you pass it to a factory. See [WebSocket clients](/effect-api-query/guides/websocket-clients/), [client lifecycle](/effect-api-query/concepts/client-lifecycle/), and [stream tracing](/effect-api-query/guides/trace-streams/).

For complete hosts and applications, [run the examples](/effect-api-query/examples/).
