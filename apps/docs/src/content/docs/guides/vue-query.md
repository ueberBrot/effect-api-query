---
title: Vue Query
description: Create the utilities once and rebuild generated options with Vue computed.
---

Install `VueQueryPlugin`, create the utilities once, and pass generated options to Vue Query.

See [compatibility](/effect-api-query/reference/compatibility-and-limits/#requirements-and-tested-integrations) for Vue requirements and tested versions.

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

Call the builder inside Vue `computed` so reactive changes produce a new key and function. An options object built once keeps its original input.

Keep [captured input](/effect-api-query/concepts/data-normalization/#keep-captured-inputs-unchanged) unchanged while options can run.

In component setup, use `rpc` from `api.ts`. Here `users.read` returns a user with a name.

```ts
import { useQuery } from "@tanstack/vue-query";
import { skipToken } from "@ueberbrot/effect-api-query";
import { computed, ref } from "vue";

import { rpc } from "./api.ts";

const userId = ref<number | undefined>(1);
const options = computed(() =>
  rpc.users.read.queryOptions({
    input: userId.value === undefined ? skipToken : { id: userId.value },
    select: (user) => user.name,
  })
);
```

Pass the computed value to the hook.

```ts
const user = useQuery(options);
```

Read the selected value from `user.data.value`. The hook infers the selected value and execution error types.

Use the same computed pattern for pages, streams, and HTTP metadata. For a write, pass `rpc.users.write.mutationOptions()` to `useMutation`. Pass each input to `mutate(variables)`. Use `computed` for mutation settings that depend on state.

## Choose native options carefully

Vue calls a function-valued `enabled` with no arguments. Set a boolean in computed options or use a zero-argument getter. Adapt Core's `enabled(query)` before using it in Vue.

An initializer that can return `undefined` yields optional data. Plain options with a defined seed keep the data type defined. Vue's computed overload can keep the type optional even with a defined seed. Pass `initialData: undefined` to clear an inherited seed.

## Own the native integration

Use one resolved Query Core version and a compiler that Vue supports. Follow [cache and client lifetime](/effect-api-query/integrations/#own-the-cache-and-client-lifetime) when you dispose of the client or replace an owner.
