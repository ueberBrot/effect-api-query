---
title: Angular Query
description: Create the utilities once and rebuild generated options from Angular signals.
---

Build options in the accessor passed to `injectQuery`. When a signal changes, Angular can rebuild the key and function. This works for both factories.

See [compatibility](/effect-api-query/reference/compatibility-and-limits/#requirements-and-tested-integrations) for Angular requirements and tested versions. See [cache and client lifetime](/effect-api-query/integrations/#own-the-cache-and-client-lifetime) for cleanup. Use the same Angular release for core, common, compiler, and platform-browser. Handle server rendering and hydration in the app.

Keep [captured input](/effect-api-query/concepts/data-normalization/#keep-captured-inputs-unchanged) unchanged while the options can run.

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

## Create queries in an injection context

Register `provideTanStackQuery(() => new QueryClient())` in the app providers. Import `QueryClient` and `provideTanStackQuery` from `@tanstack/angular-query`. In a component, field initializers run in an injection context, so `injectQuery` works there. Read signals inside the `injectQuery` accessor. The example's `users.read` takes a numeric ID and returns a user. Use `select` to read the name.

```ts
import { Component, signal } from "@angular/core";
import { injectQuery } from "@tanstack/angular-query";

import { rpc } from "./api.ts";

@Component({ selector: "app-user-name", template: "{{ user.data() }}" })
export class UserName {
  readonly id = signal(1);
  readonly user = injectQuery(() =>
    rpc.users.read.queryOptions({
      input: { id: this.id() },
      select: (user) => user.name,
    })
  );
}
```

Use `injectInfiniteQuery` with `infiniteOptions` for pages. Use `injectMutation` with `mutationOptions` for writes. Pass variables each time the mutation runs. Read query results with signals such as `data()`, `error()`, and `fetchStatus()`.

Use the same accessor for `streamedOptions`, `liveOptions`, and HTTP `metadataOptions`.

## Set initial data

A query with `skipToken` can have `undefined` data in Angular even if it has defined `initialData`. The defined-data overload requires a function. An initializer that can return `undefined` also yields optional data.
