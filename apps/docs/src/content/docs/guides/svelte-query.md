---
title: Svelte Query
description: Create the utilities once and rebuild generated options from Svelte reactive input.
---

Call the builder inside Svelte's reactive accessor. When input changes, the accessor creates a new key and query function. The pattern works for either adapter.

See [compatibility](/effect-api-query/reference/compatibility-and-limits/#requirements-and-tested-integrations) for Svelte requirements and tested versions. See [cache and client lifetime](/effect-api-query/integrations/#own-the-cache-and-client-lifetime) for cleanup and [hydration](/effect-api-query/guides/hydrate-unary-data/) for server rendering.

Keep [captured input](/effect-api-query/concepts/data-normalization/#keep-captured-inputs-unchanged) unchanged while options can run.

## Create the utilities once

Create `rpc` once, in its own module such as `api.ts`. Pass a Layer that provides the RPC protocol. The first query builds the Effect client from this Layer. The client stays open while the app runs, so you need no cleanup code.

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

For an HTTP API, call `createHttpApiQueryUtils(AppApi, { layer: FetchHttpClient.layer, baseUrl: "/" })` instead. Components import `rpc` from `api.ts`. See [when to call dispose()](/effect-api-query/concepts/client-lifecycle/#when-to-call-dispose) for tests, server shutdown, and hot reload.

## Create native queries

Pass the QueryClient to Svelte Query's `QueryClientProvider`. Read reactive values inside the `createQuery` accessor. This component's `users.read` takes an ID and returns a user.

```svelte
<script lang="ts">
  import { createQuery } from '@tanstack/svelte-query'
  import { rpc } from './api.ts'

  let id = $state(1)
  const user = createQuery(() =>
    rpc.users.read.queryOptions({
      input: { id },
      select: (user) => user.name,
    }),
  )
</script>
```

For pages, use `createInfiniteQuery(() => rpc.users.list.infiniteOptions(...))`. For writes, use `createMutation(() => rpc.users.write.mutationOptions(...))`. Pass variables to each mutation. Keep mutation options static if their callbacks and settings do not depend on state.

Use the same accessor for `streamedOptions`, `liveOptions`, and HTTP `metadataOptions`.

## Set initial data and module resolution

With defined `initialData`, a skipped query keeps the defined-data type. If the initializer can return `undefined`, the result data is optional.

Use `module: "ESNext"` and `moduleResolution: "Bundler"` for the Svelte app. The tested Svelte Query declarations need Bundler resolution for `.svelte` files. Strict NodeNext checking reports an upstream `Box` import error.
