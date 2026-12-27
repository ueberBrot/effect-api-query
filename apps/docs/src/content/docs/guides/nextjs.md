---
title: Next.js App Router
description: Prefetch generated options in a Server Component, transfer decoded data, and read it with useQuery in a Client Component.
---

Use generated options in Next.js App Router pages. A Server Component prefetches into a QueryClient for that request. `dehydrateQueries` encodes the successful queries. `HydrateQueries` decodes them in the browser, and Client Components read them with the native `useQuery` hook.

This guide uses the `AppApi` contract from the [React guide](/effect-api-query/guides/react-query/#shared-contract). Save it as `http-contract.ts`. Install `next`, React, `@tanstack/react-query`, Effect, and `@ueberbrot/effect-api-query`. The examples keep all files in one folder. Change the import paths to match your project. They end in `.ts` and `.tsx`, so set `allowImportingTsExtensions` to `true` in `tsconfig.json`, or drop the extensions.

## Create the shared module

Save this code as `api.ts`. Server and Client Components both import it.

```ts
import { QueryClient } from "@tanstack/react-query";
import {
  createContractHydrationRegistry,
  createHttpApiQueryUtils,
} from "@ueberbrot/effect-api-query";
import { FetchHttpClient } from "effect/http";

import { AppApi } from "./http-contract.ts";

export const http = createHttpApiQueryUtils(AppApi, {
  baseUrl: "http://localhost:4000",
  layer: FetchHttpClient.layer,
});

export const registry = createContractHydrationRegistry(AppApi);

export const makeQueryClient = () =>
  new QueryClient({ defaultOptions: { queries: { staleTime: 60_000 } } });
```

Set the base URL to your API server, and allow the origin of the Next.js app in its CORS settings. Do not use the origin of the Next.js app. There, `/users/1` is the page itself, so the page would request itself and hang.

The tree builds its HTTP client on the first request. Each module graph that imports `api.ts` gets its own tree, so the server can hold more than one. Each browser tab gets one tree. On the server, a tree serves every request, so keep per-user credentials out of its Layer. If a request must send the user's token, [create a tree for that request](/effect-api-query/concepts/client-lifecycle/#create-a-tree-for-each-server-request). The shared tree needs no `dispose()` call. It lives as long as the server process or, in the browser, as long as the page.

`registry` derives a [hydration codec](/effect-api-query/guides/hydrate-query-views/) for each endpoint from the contract. It encodes values that JSON cannot carry, such as Schema classes, bigint values, and bytes. Its codecs need no services, so the Promise helpers can run them.

The `staleTime` keeps hydrated data fresh for 60 seconds. Without it, the browser refetches the data right after hydration.

## Provide a QueryClient and hydrate snapshots

Save this code as `providers.tsx`.

```tsx
"use client";

import type { DehydratedState } from "@tanstack/react-query";
import { QueryClientProvider, environmentManager } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { HydrateQueries } from "@ueberbrot/effect-api-query/react";
import type { ReactNode } from "react";

import { makeQueryClient, registry } from "./api.ts";

let browserQueryClient: QueryClient | undefined;

const getQueryClient = () => {
  if (environmentManager.isServer()) {
    return makeQueryClient();
  }
  browserQueryClient ??= makeQueryClient();
  return browserQueryClient;
};

export function Providers({ children }: { readonly children: ReactNode }) {
  return (
    <QueryClientProvider client={getQueryClient()}>
      {children}
    </QueryClientProvider>
  );
}

export function Hydrate({
  state,
  children,
}: {
  readonly state: DehydratedState;
  readonly children: ReactNode;
}) {
  return (
    <HydrateQueries registry={registry} state={state}>
      {children}
    </HydrateQueries>
  );
}
```

`Providers` gives each server render a new QueryClient and keeps one QueryClient in the browser.

`HydrateQueries` decodes the snapshot and puts it in that QueryClient before the children render. `Hydrate` adds the registry, because a Server Component cannot pass one as a prop. If an entry fails to decode, the cache does not change and the nearest error boundary shows the failure.

If the cache already holds a query, only a newer snapshot replaces its data.

Wrap the app in `Providers` in your root layout:

```tsx
import type { ReactNode } from "react";

import { Providers } from "./providers.tsx";

export default function RootLayout({
  children,
}: {
  readonly children: ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
```

## Read the data in a Client Component

Save this code as `user-card.tsx`. It uses the same generated options as the server.

```tsx
"use client";

import { useQuery } from "@tanstack/react-query";
import { getDeclaredError } from "@ueberbrot/effect-api-query";

import { http } from "./api.ts";

export function UserCard({ id }: { readonly id: number }) {
  const user = useQuery(
    http.users.get.queryOptions({ input: { params: { id } } })
  );
  if (user.isPending) {
    return <p>Loading user…</p>;
  }
  if (getDeclaredError(user.error) === "user-not-found") {
    return <p role="alert">No user has ID {id}.</p>;
  }
  if (user.isError) {
    return <p role="alert">Could not load the user.</p>;
  }
  return <h1>{user.data.name}</h1>;
}
```

## Prefetch in a Server Component

Save this code as the page of the `users/[id]` route.

```tsx
import { dehydrateQueries } from "@ueberbrot/effect-api-query";
import { notFound } from "next/navigation";

import { http, makeQueryClient, registry } from "./api.ts";
import { Hydrate } from "./providers.tsx";
import { UserCard } from "./user-card.tsx";

export default async function UserPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  const id = Number((await params).id);
  if (!Number.isSafeInteger(id)) {
    notFound();
  }
  const queryClient = makeQueryClient();
  await queryClient.prefetchQuery(
    http.users.get.queryOptions({ input: { params: { id } } })
  );
  const state = await dehydrateQueries(queryClient, registry);
  return (
    <Hydrate state={state}>
      <UserCard id={id} />
    </Hydrate>
  );
}
```

The page creates a new QueryClient for each request, so users never share server cache entries. If the request fails, `prefetchQuery` does not throw: the query stays out of the snapshot and the browser fetches it again. `queryOptions` does throw if the input does not match the contract, so the page checks the ID first. Without the check, `/users/abc` returns HTTP 500.

The snapshot holds encoded, JSON-safe data, so Next.js can pass it to a Client Component.

You can skip the registry if every cached value consists only of plain objects, arrays, primitives, `Date`, bigint, and typed arrays, as in this guide. Pass the result of the native `dehydrate` to the `HydrationBoundary` of TanStack Query instead. Keep the registry for all other values. Next.js rejects Schema classes, but it turns `Option`, `Duration`, and `DateTime` values into plain JSON without failing the render. The native way also sends every response header of a metadata query to the browser.

## Separate data for each user

On the server, each request has its own QueryClient. In the browser, one QueryClient serves the page until it reloads. If the data depends on the signed-in user, reload the page when the user changes, for example with `window.location.assign("/")`. Clearing or resetting the QueryClient is not enough, because a remounted page can hydrate the snapshot of the previous user again. You can also include a safe user identifier in `keyPrefix` on both the utility tree and the registry. Keep credentials out of keys. See [semantic keys](/effect-api-query/concepts/semantic-keys/) and [switch cache owners](/effect-api-query/guides/switch-cache-owners/).

A codec that needs services cannot run in `dehydrateQueries` or `HydrateQueries`. For that case, run `registry.encodeQueries` and `registry.decodeQueries` with your runtime. See [hydrate query views](/effect-api-query/guides/hydrate-query-views/#prepare-a-snapshot-with-services).

For streams, capture the data with a [stream snapshot](/effect-api-query/guides/stream-snapshots/) before you dehydrate.
