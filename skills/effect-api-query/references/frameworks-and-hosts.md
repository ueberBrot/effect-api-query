# Native frameworks, transports, and supported hosts

Use the [integration overview](https://ueberbrot.github.io/effect-api-query/integrations/) to choose a native framework hook or router setup.

## Rebuild captured options from reactive input

Give the framework's native Query provider the module-level QueryClient. Call builders inside the framework's reactive options computation so changes create fresh input, key, and query function. Pass mutation variables when the mutation runs.

| Framework | Native options construction |
| --- | --- |
| React | Rebuild the builder result as component input changes and use ordinary Query hooks |
| Vue | `computed(() => rpc.users.read.queryOptions(...))` passed to `useQuery` |
| Solid | `useQuery(() => rpc.users.read.queryOptions(...))` |
| Svelte | `createQuery(() => rpc.users.read.queryOptions(...))` |
| Angular | `injectQuery(() => rpc.users.read.queryOptions(...))` inside an injection context |

Reuse the same pattern for pages, metadata, and streams. This module builds the tree once and exports hooks for components.

```ts
import { useQuery as useSolidQuery } from "@tanstack/solid-query";
import { useQuery as useVueQuery } from "@tanstack/vue-query";
import { createRpcQueryUtils, skipToken } from "@ueberbrot/effect-api-query";
import { Layer, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { Rpc, RpcClient, RpcGroup, RpcSerialization } from "effect/rpc";
import { computed, ref } from "vue";

const UsersRpcs = RpcGroup.make(
  Rpc.make("users.read", {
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

export const AppRpcs = UsersRpcs.merge(OrdersRpcs);

const protocol = RpcClient.layerProtocolHttp({
  url: "http://localhost:3000/rpc",
}).pipe(Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer]));

const rpc = createRpcQueryUtils(AppRpcs, {
  keyPrefix: ["users-app"],
  layer: protocol,
});

export function useVueUser() {
  const id = ref<number | undefined>(1);
  const options = computed(() =>
    rpc.users.read.queryOptions({
      input: id.value === undefined ? skipToken : { id: id.value },
      select: (user) => user.name,
    })
  );
  const user = useVueQuery(options);
  return { id, user };
}

export function useSolidUser(id: () => number | undefined) {
  return useSolidQuery(() => {
    const value = id();
    return rpc.users.read.queryOptions({
      input: value === undefined ? skipToken : { id: value },
      select: (user) => user.name,
    });
  });
}
```

Let the builder and hook infer data and errors. For Vue, set `enabled` to a boolean or a zero-argument getter. Solid can use Core's `enabled(query)` callback.

In the tested versions, Solid query and infinite hooks accept a defined seed or no seed. Vue accepts a possibly undefined initializer. Its computed overload can return optional data even with a defined seed. Use `initialData: undefined` to clear an inherited seed. With `skipToken` and defined initial data, Angular returns optional data and Svelte returns defined data. Both accept possibly undefined initializers and return optional data then.

For Svelte, set `module: 'ESNext'` and `moduleResolution: 'Bundler'` for its `.svelte` declarations. In Angular, import from `@tanstack/angular-query`, register `provideTanStackQuery(() => new QueryClient())`, and call query hooks inside an injection context. Results are signals such as `data()`.

When the last ordinary observer leaves, TanStack can cancel an abort-aware query. Keep the client alive through local cleanup. To switch owners, follow [cache workflows](cache-workflows.md#replace-an-owner-in-order).

## Mount a provider and recover Suspense

In React 18 or 19, render TanStack's `QueryClientProvider` with the module-level QueryClient, and let components call native hooks such as `useQuery(http.users.get.queryOptions({ input }))`. See the [minimal React app](https://ueberbrot.github.io/effect-api-query/guides/react-query/#build-a-minimal-app).

The `@ueberbrot/effect-api-query/react` subpath has two uses: `HydrateQueries` for [server snapshots](hydration-and-ssr.md#derive-query-view-codecs-and-prepare-the-native-snapshot), and per-user caches with owner swaps. For an owner swap, start an owner with `acquireQueryOwner` from `@ueberbrot/effect-api-query/advanced`, then expose it with `createQueryUtilsContext`, `QueryOwnerProvider`, or `useQueryOwner`. The subpath uses optional React and React Query peers. The provider's QueryClient boundary remounts observers when the client changes. If the host already provides the cache, set `provideQueryClient={false}`. App code calls `owner.dispose()` on retirement. Strict Mode and Activity effect cleanup do not retire the owner. See [per-user caches and owner swaps](https://ueberbrot.github.io/effect-api-query/guides/react-query/#per-user-caches-and-owner-swaps). If one QueryClient serves every user, clear it on sign-out or put the user's safe identity in `keyPrefix` instead.

For Next.js App Router, share one module-level tree and contract registry between Server and Client Components. Give each server render its own QueryClient and keep one in the browser. Prefetch in a Server Component, send `dehydrateQueries` output, and restore it with `HydrateQueries` around the Client Components. Keep per-user credentials out of a module-level server tree's Layer; for the user's token, use a [per-request tree](hydration-and-ssr.md#create-a-tree-for-each-server-request). See [Next.js App Router](https://ueberbrot.github.io/effect-api-query/guides/nextjs/).

Wrap the React error boundary and Suspense in `QueryErrorResetBoundary`. On retry, reset both error states. If a background refetch fails while data exists, the screen can still render that data. Show the error locally after fetching stops, or explicitly throw it for boundary recovery.

For independent reads, pass generated options to `useSuspenseQueries` to start them together. Use ordinary hooks or observers if cancellation matters. Suspense hooks reject skipped options. See [Suspense recovery](https://ueberbrot.github.io/effect-api-query/guides/suspense-and-recovery/).

For working code, see the [HTTP workflows](https://ueberbrot.github.io/effect-api-query/examples/http-workflows/): typed errors, uploads, stream sharing, and recovery.

## Dispose during hot reload

In a Vite app, dispose of the browser's module-level tree when Vite replaces its module. Vite runs `dispose` only for a module that accepts its own updates, and `invalidate` passes the update on to the importers.

```ts no-check
if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot?.invalidate());
  import.meta.hot.dispose(() => rpc.dispose());
}
```

TypeScript knows `import.meta.hot` only with the Vite client types: add `"vite/client"` to `types` in `tsconfig.json`, or add `/// <reference types="vite/client" />` to a `.d.ts` file.

## Test against real handlers

Choose the test seam by what must run. Give each test its own QueryClient with `retry: false`.

| To test | Do this |
| --- | --- |
| What a component shows for known data | `queryClient.setQueryData(http.users.get.queryKey({ input }), value)` with the decoded value and `staleTime: Infinity` |
| Loading, declared errors, and requests through the app's module-level tree | Replace `globalThis.fetch` with a web handler, because `FetchHttpClient` reads it for each request |
| Mutations and cache rules without a component | Pass `RpcTest.makeClient(AppRpcs)` or `HttpApiTest.groups(AppApi, ["users"])` as `client` |

This module replaces `fetch`. In a project, import the contract, and use the handlers of the server or write them for the test.

```ts
import { Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import {
  HttpApi,
  HttpApiBuilder,
  HttpApiEndpoint,
  HttpApiGroup,
} from "effect/http-api";
import { vi } from "vitest";

const AppApi = HttpApi.make("app").add(
  HttpApiGroup.make("users").add(
    HttpApiEndpoint.get("get", "/users/:id", {
      params: { id: Schema.Int },
      success: Schema.Struct({ id: Schema.Int, name: Schema.String }),
    })
  )
);

const handlers = HttpApiBuilder.group(AppApi, "users", (users) =>
  users.handle("get", ({ params }) =>
    Effect.succeed({ id: params.id, name: "Ada" })
  )
);

const server = HttpRouter.toWebHandler(
  HttpApiBuilder.layer(AppApi).pipe(
    Layer.provide([handlers, HttpServer.layerServices])
  ),
  { disableLogger: true }
);

vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
  server.handler(new Request(input, init))
);
```

Restore `fetch` and await `server.dispose()` after the tests. The in-memory clients need a Scope, which `it.effect` from `@effect/vitest` provides. `RpcTest` skips serialization, so test encoding through `fetch`. See [test queries](https://ueberbrot.github.io/effect-api-query/guides/test-queries/) for complete tests.

## Match application dependencies

Use the [compatibility table](https://ueberbrot.github.io/effect-api-query/reference/compatibility-and-limits/#requirements-and-tested-integrations) to select library peers and framework wrappers. Use a compiler supported by the framework's tooling.

Match Effect runtime, testing, and platform releases within the installed package's peer range. The minimum checked consumer compiler is TypeScript 5.9.3.

Before 1.0, breaking contracts, new capabilities, and support changes can appear in minor releases. See [compatibility and limits](https://ueberbrot.github.io/effect-api-query/reference/compatibility-and-limits/) for the release policy.

Keep app and wrapper on one resolved Query Core version. Keep Angular core, common, compiler, and platform-browser on the same release.

Match the site's version badge to the installed package before applying its examples. For another version, use the installed declarations and guidance.

## Keep transport and host ownership explicit

Choose the transport your application already owns.

- HTTP RPC needs a protocol Layer with matching serialization, or a ready client in a live Scope. Follow [RPC setup](rpc.md).
- For RPC over WebSocket, pass `RpcClient.layerProtocolSocket()` as `layer`, with serialization, `Socket.layerWebSocket(url)`, and `Socket.layerWebSocketConstructorGlobal`. One tree shares one connection. The protocol reconnects, but calls that were open fail. A query `retry` policy starts them again and counts retries over the whole life of a stream. Set authentication and replay in the app. Wait for a server acknowledgement if you need proof of cleanup.
- Server-local RPC can use public decoded messages inside the request Scope. Server-owned services define authority. Use a schema-aware protocol when wire validation or codec effects matter.
- A module-level server tree can serve many requests if its Layer holds no per-user credentials. Give each request its own QueryClient. If a request sends the user's token, create a [tree for that request](hydration-and-ssr.md#create-a-tree-for-each-server-request). A browser window or dedicated worker owns its client, runtime, Scope, and cache. Configure cross-host transport, authentication, and synchronization separately. Wait for worker cleanup before termination.

The app supplies transport batching, platform services, and providers. Execution guards use same-realm `instanceof`. Across realms, transfer a safe error DTO.

For buffered JSON RPC batches, limit message count before dispatch and count encoded response bytes as replies arrive. Reject overflow with HTTP 413. A response-limit rejection can follow completed operations, so avoid retrying a batch of writes as a unit.

See [Vue](https://ueberbrot.github.io/effect-api-query/guides/vue-query/), [Solid](https://ueberbrot.github.io/effect-api-query/guides/solid-query/), [Svelte](https://ueberbrot.github.io/effect-api-query/guides/svelte-query/), and [Angular](https://ueberbrot.github.io/effect-api-query/guides/angular-query/) for native hooks. See [client lifecycle](https://ueberbrot.github.io/effect-api-query/concepts/client-lifecycle/) and [WebSocket clients](https://ueberbrot.github.io/effect-api-query/guides/websocket-clients/) for host and transport setup.

See [query owner setup](cache-workflows.md#opt-in-to-query-owner-setup) for acquired and borrowed resources. For execution errors, follow [failure handling](https://ueberbrot.github.io/effect-api-query/guides/handle-failures/) and [retry queries](https://ueberbrot.github.io/effect-api-query/guides/retry-queries/).
