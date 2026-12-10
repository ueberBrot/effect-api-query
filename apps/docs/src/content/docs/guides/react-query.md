---
title: React Query
description: Build a minimal React app with a Layer-owned utility tree and native React Query hooks.
---

Pass the generated options to React Query hooks. Create the utility tree and the QueryClient once, at module level. Build options in the component so they pick up new input on render.

See [compatibility](/effect-api-query/reference/compatibility-and-limits/#requirements-and-tested-integrations) for React requirements and tested versions.

## Build a minimal app

Install React, React DOM, `@tanstack/react-query`, Effect, and `effect-api-query`. This example needs a server that implements the contract below. `GET /users/:id` returns an object with `id` and `name`. If the user does not exist, it returns status 404 with the body `"user-not-found"`.

### Shared contract

Save `AppApi` in `http-contract.ts` and import it on the server and client. It has a `users` group and an `orders` group. This page only queries `users.get`.

```ts
import { Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";

const users = HttpApiGroup.make("users").add(
  HttpApiEndpoint.get("get", "/users/:id", {
    params: { id: Schema.Int },
    success: Schema.Struct({ id: Schema.Int, name: Schema.String }),
    error: Schema.Literal("user-not-found").pipe(
      HttpApiSchema.status("NotFound")
    ),
  })
);

const orders = HttpApiGroup.make("orders").add(
  HttpApiEndpoint.get("list", "/users/:userId/orders", {
    params: { userId: Schema.Int },
    success: Schema.Array(
      Schema.Struct({ id: Schema.Int, total: Schema.Finite })
    ),
  })
);

export const AppApi = HttpApi.make("app").add(users, orders);
```

### Utilities and QueryClient

Save this code as `api.ts`. Set the base URL to your server.

```ts
import { QueryClient } from "@tanstack/react-query";
import {
  createHttpApiQueryUtils,
  retryExecutionError,
} from "@ueberbrot/effect-api-query";
import { FetchHttpClient } from "effect/http";

import { AppApi } from "./http-contract.ts";

export const http = createHttpApiQueryUtils(AppApi, {
  baseUrl: "http://localhost:3000",
  layer: FetchHttpClient.layer,
});

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: retryExecutionError() } },
});
```

Pass the whole HttpApi that the server serves. Each group and endpoint becomes a nested leaf, such as `http.users.get` and `http.orders.list`. The tree builds each leaf on first access, so a large contract costs little. Create a separate tree only for a separate API or service.

The factory does not connect, so both values can live at module level. The first query builds the Layer and the HTTP client.

`retryExecutionError()` tells TanStack Query which failed queries to retry. It retries a transport failure, such as a lost connection or a timeout, up to three times. A declared error, such as `"user-not-found"`, shows at once, because another attempt gets the same answer. See [retry queries](/effect-api-query/guides/retry-queries/).

### Component and provider

Save this code as `users-app.tsx`. `UserCard` passes generated options to the native `useQuery` hook. `App` renders the card inside `QueryClientProvider`.

```tsx
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { getDeclaredError } from "@ueberbrot/effect-api-query";

import { http, queryClient } from "./api.ts";

export const UserCard = ({ id }: { readonly id: number }) => {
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
};

export const App = () => (
  <QueryClientProvider client={queryClient}>
    <UserCard id={1} />
  </QueryClientProvider>
);
```

`QueryClientProvider` is the standard TanStack Query provider. effect-api-query needs no provider of its own.

`getDeclaredError` returns the single typed failure in the error. That includes failures the contract declares, here `"user-not-found"`, and typed transport failures such as `HttpClientError`. It returns `undefined` while the query has no error, and for defects, interruptions, and errors with several failures. Compare the result with the failures you expect, as the component does with `"user-not-found"`. For a tagged error class, check its `_tag`. Other cases show the generic message. See [handle failures](/effect-api-query/guides/handle-failures/) for the other helpers.

### Application entry point

In `main.tsx`, render the app in the root element from your HTML.

```tsx
import { createRoot } from "react-dom/client";

import { App } from "./users-app.tsx";

const element = document.getElementById("root");
if (element === null) {
  throw new Error("Missing application root element");
}

createRoot(element).render(<App />);
```

The utility tree and the QueryClient live as long as the page, so the app does not close them. Do not call `dispose()` from a component or an effect cleanup. See [when to call dispose()](/effect-api-query/concepts/client-lifecycle/#when-to-call-dispose) for tests, hot reload, and tree replacement.

See [client lifecycle](/effect-api-query/concepts/client-lifecycle/) before adding open streams or concurrent writes. For RPC, create the tree as in the [RPC quick start](/effect-api-query/getting-started/quick-start/) and use it in the same way.

## Per-user caches and owner swaps

A module-level QueryClient keeps data until you clear it. If the data depends on the signed-in user, clear the cache when the user changes, or include a safe user identifier in `keyPrefix`.

If each user needs an independent QueryClient, client, and resources, use the optional `acquireQueryOwner` helper from `@ueberbrot/effect-api-query/advanced`. The React subpath provides a typed context for the owner.

```ts
import { createHttpApiQueryUtils } from "@ueberbrot/effect-api-query";
import { acquireQueryOwner } from "@ueberbrot/effect-api-query/advanced";
import { createQueryUtilsContext } from "@ueberbrot/effect-api-query/react";
import { ManagedRuntime } from "effect";
import { FetchHttpClient } from "effect/http";
import { HttpApiClient } from "effect/http-api";

import { AppApi } from "./http-contract.ts";

export const startUserOwner = (baseUrl: string) =>
  acquireQueryOwner(async (setup) => {
    const runtime = await setup.acquire(
      () => ManagedRuntime.make(FetchHttpClient.layer),
      async (acquired) => acquired.dispose()
    );
    const client = await runtime.runPromise(
      HttpApiClient.make(AppApi, { baseUrl })
    );
    return setup.trackUtils(
      createHttpApiQueryUtils(AppApi, { client, runtime })
    );
  });

export type UserOwner = Awaited<ReturnType<typeof startUserOwner>>;

export const { Provider: UserOwnerProvider, useQueryUtils: useUserUtils } =
  createQueryUtilsContext<UserOwner["resources"]>();
```

Render `<UserOwnerProvider owner={owner}>` and read the tree with `useUserUtils()`. The provider also supplies the QueryClient of the owner. It remounts its subtree when the QueryClient changes, so observers attach to the new cache. If you only need the owner and its cache, use `QueryOwnerProvider` with `useQueryOwner`. When a host such as TanStack Start provides the cache, set `provideQueryClient={false}`.

When the user changes, await `owner.dispose()` and start a new owner. Disposal cancels queries, waits for local work, clears the cache, and releases the runtime. React Strict Mode and Activity can clean up effects without retiring the owner. See [switch cache owners](/effect-api-query/guides/switch-cache-owners/#opt-in-owner-helper) for writes and retirement order.

## Choose the native hook

Use these hooks with either adapter. RPC takes [payload constructor input](/effect-api-query/concepts/data-normalization/#query-stable-rpc-payloads). HTTP takes [decoded request input](/effect-api-query/concepts/data-normalization/#decoded-http-inputs).

| Native consumer | Generated options | Cached representation |
| --- | --- | --- |
| `useQuery` | `queryOptions`, HTTP `metadataOptions` | Decoded data, or decoded data with status and headers |
| `useInfiniteQuery` | `infiniteOptions` | Pages with their page parameters |
| `useQuery` | `streamedOptions`, `liveOptions` | Retained history, or the latest emitted value |
| `useMutation` | `mutationOptions` | Mutation result, with variables supplied when `mutate` runs |

Pass native options such as `select`, `staleTime`, and `retry` through the builder. `select` changes what the hook returns while the cache keeps the full query value. Set hashing on QueryClient. See [RPC builders](/effect-api-query/reference/generated-builders/) and [HTTP builders](/effect-api-query/reference/http-builders/) for keys and functions.

## Share policy and refresh affected reads

To reuse endpoint-aware defaults across components and loaders, set [shared policies](/effect-api-query/guides/query-defaults/). Local projections and callbacks retain native inference.

Pass generated options to `useMutation` and supply variables through `mutate`. Choose which reads to mark stale with [cache keys and filters](/effect-api-query/guides/cache-filters/). See [optimistic updates](/effect-api-query/guides/optimistic-writes/) to seed a result or roll back a local change.

## Streams and Suspense

Ordinary hooks show stream data while fetching continues. Set [history retention](/effect-api-query/guides/choose-stream-history/) and wait for local stream finalizers before releasing clients.

Use ordinary hooks when the screen needs cancellation. For buffered reads with Suspense, see [reset boundaries, handle failed refetches, and start reads together](/effect-api-query/guides/suspense-and-recovery/).

For loaders and server rendering, see [Router and Start](/effect-api-query/guides/tanstack-start/). To try a complete client app, [run the Vite React example](/effect-api-query/examples/#run-vite-react).

## Handle failures and retries

Inspect declared failures, defects, and interruption in the [Effect Cause](/effect-api-query/guides/handle-failures/). Choose [one retry layer](/effect-api-query/guides/retry-queries/) to keep attempt counts predictable.
