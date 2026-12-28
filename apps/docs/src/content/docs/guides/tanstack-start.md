---
title: TanStack Router and Start
description: Reuse generated options in Router loaders and components, then connect Start request ownership and hydration.
---

Use the same generated options in a TanStack Router loader and Query hook. Start uses that pattern for server rendering too.

Create `queryUtils` with the [RPC](/effect-api-query/getting-started/quick-start/) or [HTTP](/effect-api-query/getting-started/http-quick-start/) factory. Put it and its QueryClient in router context. If results depend on a user or tenant, use a safe cache prefix.

## Reuse options in a Router loader and component

This example needs a `users.list` operation without input that returns an array of users. Add it to the contract of the quick start, or use one of your own operations. In the route module, load it with the context's QueryClient and utilities. Register the existing `UsersRoute` component.

```tsx
export const Route = createFileRoute("/users")({
  loader: async ({ context }) => {
    await context.queryClient.query(
      context.queryUtils.users.list.queryOptions()
    );
  },
  component: UsersRoute,
});
```

The loader returns nothing. The component reads the data from the query cache. In Start, the router also serializes the return value of a loader, and that fails for Schema classes.

Inside `UsersRoute`, pass the same options to the hook.

```ts
const { queryUtils } = Route.useRouteContext();
const users = useSuspenseQuery(queryUtils.users.list.queryOptions());
```

Set `staleTime` long enough to keep loader data fresh during hydration and navigation. Use the same prefixes and inputs on the server and browser so the options address the same cache entry.

Route params and search values already give both sides the same input. If the loader chooses the input, return it and pass `Route.useLoaderData()` to the same builder in the component. If your transport cannot carry a value, encode it with its Schema in the loader and decode it in the component.

For pages, pass `infiniteOptions` to `queryClient.infiniteQuery` in the loader and `useInfiniteQuery` in the component. After a write, use the relevant group key to mark reads stale. See [cache filters](/effect-api-query/guides/cache-filters/) and [RPC builders](/effect-api-query/reference/generated-builders/).

## Add Start server rendering

For a browser-only Router app, use the loader and hook above. In Start, connect the native SSR Query integration.

### Own request lifetimes and hydration

For each request, create a QueryClient. If the request sends the user's credentials, also [create a tree for that request](/effect-api-query/concepts/client-lifecycle/#create-a-tree-for-each-server-request). A user or tenant prefix only separates keys inside one cache, so each request still needs its own QueryClient.

Connect the router to the request's QueryClient with TanStack's SSR integration.

```ts
import { defaultShouldDehydrateQuery } from "@tanstack/react-query";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";

setupRouterSsrQueryIntegration({
  router,
  queryClient,
  dehydrateOptions: {
    shouldDehydrateQuery: (query) =>
      defaultShouldDehydrateQuery(query) &&
      query.state.error === null &&
      query.state.fetchFailureReason === null,
  },
});
```

Dehydrate the server QueryClient and hydrate a separate browser QueryClient. Register cleanup with the server request. When rendering completes or the request aborts, cancel outstanding queries. Await snapshot captures and local iterator cleanup before releasing clients and runners.

Keep browser resources alive while the browser app uses them.

### Send Schema classes to the browser

Plain objects, arrays, `Date`, and `bigint` values need no extra code. The router serializes them. It cannot serialize a class instance, so a Schema class in the cache makes the server respond with HTTP 500.

Create a registry from the contract, with the `keyPrefix` of your utilities. Let the router's own hooks send those queries, and exclude them from the integration.

```ts
const registry = createContractHydrationRegistry(httpApi, {
  keyPrefix: ["start"],
});
const router = createRouter({
  routeTree,
  context,
  dehydrate: async () => ({
    snapshot: JSON.stringify(await dehydrateQueries(queryClient, registry)),
  }),
  hydrate: ({ snapshot }) =>
    hydrateQueries(queryClient, registry, JSON.parse(snapshot)),
});

setupRouterSsrQueryIntegration({
  router,
  queryClient,
  dehydrateOptions: {
    shouldDehydrateQuery: (query) =>
      defaultShouldDehydrateQuery(query) &&
      query.state.error === null &&
      query.state.fetchFailureReason === null &&
      !registry.matches(query.queryKey),
  },
});
```

Await these queries in a loader. The router takes the snapshot after the loaders finish, so if a query starts during rendering, or is refetching at that moment, the browser fetches it again. To stream such a query, keep the shorter setup above and pass one `createSerializationAdapter` from `@tanstack/react-router` per class to `createStart`. The adapter can call `Schema.encodeSync` and `Schema.decodeSync`.

A registry covers an infinite query only if you give it a `pageParam` Schema. See [derive a registry from the contract](/effect-api-query/guides/hydrate-query-views/#derive-a-registry-from-the-contract).

## Let the browser refetch failed queries

The default filter omits queries with an error status. A successful entry can still hold an earlier failure. The filter above also omits queries with an error or fetch failure reason. The browser can refetch those queries with its own client.

If a loader failure must still render the page, catch the rejection. Then use `useQuery` in the component for pending and error states. Otherwise let the route handle the loader error. See [handle failures](/effect-api-query/guides/handle-failures/) to inspect its Cause.

## Capture a stream snapshot

For an open stream, use `fetchStreamSnapshot` with accumulated or live options. It captures a publication and waits for local iterator cleanup before settling. Dehydrate the successful result, dispose of the request resources, and let the browser reconnect with its own client.

See [stream snapshots](/effect-api-query/guides/stream-snapshots/) for capture modes, timeouts, aborts, and exclusive access to the key.

## Explore the executable example

[Run the Start app](/effect-api-query/examples/#run-tanstack-start) to try both adapters. Use the source for the integration you need.

| Task | Complete source |
| --- | --- |
| Router context and Query integration | [router.tsx](https://github.com/ueberBrot/effect-api-query/blob/main/examples/tanstack-start/src/router.tsx) |
| RPC and HTTP hydration registry | [hydration-registry.ts](https://github.com/ueberBrot/effect-api-query/blob/main/examples/tanstack-start/src/lib/hydration-registry.ts) |
| Request-owned clients and cleanup | [server-application.ts](https://github.com/ueberBrot/effect-api-query/blob/main/examples/tanstack-start/src/lib/server-application.ts) |
| HTTP failure followed by browser refetch | [http-failure.tsx](https://github.com/ueberBrot/effect-api-query/blob/main/examples/tanstack-start/src/routes/http-failure.tsx) |

Use trusted destinations on the server. The example's request-local RPC middleware captures server authority that callers cannot override. If the request needs wire validation or codec effects, use a schema-aware protocol. Decoded-message RPC bypasses transport codecs. Browser clients use separate network resources.
