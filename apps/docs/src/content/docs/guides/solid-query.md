---
title: Solid Query
description: Create the utilities once and rebuild generated options with a Solid accessor.
---

Configure `QueryClientProvider`, create the utilities once, and pass generated options to Solid Query.

See [compatibility](/effect-api-query/reference/compatibility-and-limits/#requirements-and-tested-integrations) for Solid requirements and tested versions.

## Create the utilities once

Create `rpc` once, in its own module such as `api.ts`. Pass a Layer that provides the RPC protocol. The first query builds the Effect client from this Layer. The client then stays open while the app runs. You need no extra provider and no cleanup code.

```ts
import { createRpcQueryUtils } from "@ueberbrot/effect-api-query";
import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";

import { AppRpcs } from "./contract.ts";

const protocol = RpcClient.layerProtocolHttp({ url: "/rpc" }).pipe(
  Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer])
);

export const rpc = createRpcQueryUtils(AppRpcs, { layer: protocol });
```

For an HTTP API, call `createHttpApiQueryUtils(AppApi, { layer: FetchHttpClient.layer, baseUrl: "/" })` instead. Components import `rpc` from `api.ts`. Call `dispose()` only in tests, on server shutdown, or during hot reload. See [when to call dispose()](/effect-api-query/concepts/client-lifecycle/#when-to-call-dispose).

## Rebuild options when input changes

Call the builder from Solid's options accessor so input changes produce a new key and function. A previously built object keeps the input it captured.

Keep [captured input](/effect-api-query/concepts/data-normalization/#keep-captured-inputs-unchanged) unchanged while options can run.

Use `rpc` from `api.ts` in component setup. Here `users.read` takes an ID and returns a user.

```ts
import { useQuery } from "@tanstack/solid-query";
import { skipToken } from "@ueberbrot/effect-api-query";
import { createSignal } from "solid-js";

import { rpc } from "./api.ts";

const [userId] = createSignal<number | undefined>(1);
const user = useQuery(() => {
  const id = userId();
  return rpc.users.read.queryOptions({
    input: id === undefined ? skipToken : { id },
    select: (value) => value.name,
  });
});
```

Read the selected value from `user.data`. Use the same accessor for pages, streams, and metadata. For writes, use `useMutation(() => rpc.users.write.mutationOptions())` and pass variables to `mutate`. Read any reactive mutation settings inside the accessor.

## Choose native options carefully

Solid accepts Core's `enabled(query)` callback. In the tested versions, omit `initialData` or supply a defined seed for query and infinite-query overloads. A value or initializer that can return `undefined` does not match. An explicit `initialData: undefined` clears inherited initial data.

## Own the native integration

Use one resolved Query Core version and a compiler that Solid supports. Follow [cache and client lifetime](/effect-api-query/integrations/#own-the-cache-and-client-lifetime) for observer removal and cleanup.
