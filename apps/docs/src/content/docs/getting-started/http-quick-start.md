---
title: HTTP Quick Start
description: Show a typed HTTP API query in React with a Layer-owned utility tree and TanStack Query.
---

Show the name of user 1 in a React app. [Install the package](/effect-api-query/getting-started/installation/) first. The example needs a server that implements `AppApi` at `http://localhost:3000`. The server must have a user with ID 1.

If you want to try the library with a server included, [run a complete example](/effect-api-query/examples/).

## Share the contract

Save the contract as `http-contract.ts`. Import it in both your server and client. Define one group for each domain and add them all to the HttpApi that the server serves.

```ts
import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";

const User = Schema.Struct({ id: Schema.Int, name: Schema.String });
const Order = Schema.Struct({ id: Schema.Int, total: Schema.Finite });

const users = HttpApiGroup.make("users").add(
  HttpApiEndpoint.get("get", "/users/:id", {
    params: { id: Schema.Int },
    query: { locale: Schema.String },
    success: User,
  }),
  HttpApiEndpoint.post("create", "/users", {
    payload: Schema.Struct({ name: Schema.String }),
    success: User,
  })
);

const orders = HttpApiGroup.make("orders").add(
  HttpApiEndpoint.get("list", "/users/:userId/orders", {
    params: { userId: Schema.Int },
    success: Schema.Array(Order),
  })
);

export const AppApi = HttpApi.make("app").add(users, orders);
```

## Create the utilities

Install React, React DOM, and `@tanstack/react-query`. Save this code as `api.ts`. If your server uses another address, change the base URL. In a browser, omit `baseUrl` if the page and the API have the same origin.

```ts
import { QueryClient } from "@tanstack/react-query";
import {
  createHttpApiQueryUtils,
  retryExecutionError,
} from "@ueberbrot/effect-api-query";
import { FetchHttpClient } from "effect/http";

import { AppApi } from "./http-contract.ts";

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: retryExecutionError() } },
});

export const http = createHttpApiQueryUtils(AppApi, {
  baseUrl: "http://localhost:3000",
  layer: FetchHttpClient.layer,
});
```

Pass the whole HttpApi that the server serves, not one group. Each group and endpoint becomes a nested leaf, such as `http.users.get` and `http.orders.list`. The tree builds each leaf on first access, so a large contract costs little. Create a separate tree only for a separate API or service.

`FetchHttpClient.layer` provides the `HttpClient` that sends the requests. The factory does not connect yet, so `queryClient` and `http` can live at module level. The first query builds the Layer and the HttpApiClient.

`retryExecutionError()` tells TanStack Query which failed queries to retry. It retries a transport failure, such as a lost connection or a timeout, up to three times. A declared error, such as `NotFound`, shows at once, because another attempt gets the same answer. See [retry queries](/effect-api-query/guides/retry-queries/).

## Show a user

Save this code as `main.tsx`. It renders user 1 and the number of their orders in the `root` element of your HTML page.

```tsx
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";

import { http, queryClient } from "./api.ts";

const User = ({ id }: { readonly id: number }) => {
  const user = useQuery(
    http.users.get.queryOptions({
      input: { params: { id }, query: { locale: "en" } },
    })
  );
  if (user.isPending) {
    return <p>Loading…</p>;
  }
  if (user.isError) {
    return <p role="alert">Could not load the user.</p>;
  }
  return <h1>{user.data.name}</h1>;
};

const OrderCount = ({ userId }: { readonly userId: number }) => {
  const orders = useQuery(
    http.orders.list.queryOptions({ input: { params: { userId } } })
  );
  if (orders.isPending) {
    return <p>Loading…</p>;
  }
  if (orders.isError) {
    return <p role="alert">Could not load the orders.</p>;
  }
  return <p>{orders.data.length} orders</p>;
};

const element = document.getElementById("root");
if (element === null) {
  throw new Error("Missing application root element");
}

createRoot(element).render(
  <QueryClientProvider client={queryClient}>
    <User id={1} />
    <OrderCount userId={1} />
  </QueryClientProvider>
);
```

`QueryClientProvider` is the standard TanStack Query provider. effect-api-query needs no provider of its own.

`queryOptions` returns native options for `useQuery`. Supply the declared `params` and `query` objects. The QueryClient caches the decoded user.

The tree lives as long as the page, so you do not close it. See [when to call dispose()](/effect-api-query/concepts/client-lifecycle/#when-to-call-dispose) for the cases that need cleanup.

Use a `keyPrefix` that includes a safe user or tenant identifier if the response depends on that identity. Keep credentials out of the key. [Cache keys and filters](/effect-api-query/guides/cache-filters/) shows how to target cached results.

## Authenticate requests

These examples read the token from `sessionStorage`. Replace that with the place where your app keeps its token. Both ways read the token before each request, so a new token applies to the next request. If a different user signs in, [reset the queries](#change-the-signed-in-user). Keep tokens out of `keyPrefix` and out of the query input, because both become part of the cache key.

### Add a token to each request

If your contract requires no client middleware, set the header with `transformClient`.

```ts
import { createHttpApiQueryUtils } from "@ueberbrot/effect-api-query";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { AppApi } from "./http-contract.ts";

const withToken = HttpClient.mapRequest((request) => {
  const token = sessionStorage.getItem("token");
  return token === null
    ? request
    : HttpClientRequest.bearerToken(request, token);
});

export const http = createHttpApiQueryUtils(AppApi, {
  baseUrl: "http://localhost:3000",
  layer: FetchHttpClient.layer,
  transformClient: withToken,
});
```

Without a token, the client sends the request without the header.

### Use a declared security scheme

If your `HttpApi` declares security middleware with `requiredForClient: true`, the client must provide the credential. Add `HttpApiMiddleware.layerClientSecurity` to the same Layer. It reads the credential before each request and sends it where the security scheme says. In this example, the scheme is a bearer token. Each request therefore gets an `Authorization: Bearer <token>` header.

```ts
import {
  createHttpApiQueryUtils,
  getDeclaredError,
} from "@ueberbrot/effect-api-query";
import { Effect, Layer, Redacted, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSecurity,
} from "effect/http-api";

class SignedOut extends Schema.TaggedError<SignedOut>()("SignedOut", {}) {}

class Auth extends HttpApiMiddleware.Service<
  Auth,
  { clientError: SignedOut }
>()("Auth", {
  requiredForClient: true,
  security: { bearer: HttpApiSecurity.bearer },
}) {}

const AccountApi = HttpApi.make("account").add(
  HttpApiGroup.make("me")
    .add(
      HttpApiEndpoint.get("get", "/me", {
        success: Schema.Struct({ name: Schema.String }),
      })
    )
    .middleware(Auth)
);

const AuthClient = HttpApiMiddleware.layerClientSecurity(
  Auth,
  "bearer",
  Effect.suspend(() => {
    const token = sessionStorage.getItem("token");
    return token === null
      ? Effect.fail(new SignedOut())
      : Effect.succeed(Redacted.make(token));
  })
);

const http = createHttpApiQueryUtils(AccountApi, {
  baseUrl: "http://localhost:3000",
  layer: Layer.merge(FetchHttpClient.layer, AuthClient),
});
```

If the Layer does not include the client middleware, TypeScript reports an error.

### Handle a signed-out user

The middleware declares `SignedOut` as its `clientError`. The credential Effect fails with that error when no user is signed in. The client then sends no request, and the query fails with the typed `SignedOut` error. `retryExecutionError()` does not retry it.

Read the failure with `getDeclaredError`. Here `me` is the result of `useQuery(http.me.get.queryOptions())`.

```ts
if (getDeclaredError(me.error)?._tag === "SignedOut") {
  showSignIn();
}
```

After the user signs in, the next request reads the new token. Refetch or invalidate the failed queries. To send no query while the user is signed out, pass `enabled: false`. If the operation takes input, you can pass `skipToken` as the input instead. See [conditional queries](/effect-api-query/guides/conditional-queries/).

### Change the signed-in user

The cache still holds the data of the previous user after the token changes. Wait until `queryClient.isMutating()` is 0. Then change the token and reset the queries.

```ts
sessionStorage.setItem("token", token);
void queryClient.resetQueries();
```

`resetQueries()` removes the cached data and loads the mounted queries again with the new token. Do not use `clear()` here, because mounted components keep showing the previous user. A query with `initialData` returns to that data, so if the data belongs to a user, create a new QueryClient and remount its consumers instead, as in [switch a Layer-owned tree](/effect-api-query/guides/switch-cache-owners/#switch-a-layer-owned-tree). Do not await the reset if an open stream is mounted, because the promise settles only when the stream ends.

`resetQueries()` does not touch mutations. If you do not wait for them, a late callback can write the data of the previous user into the cache, and a write that is paused offline is sent with the new token.

If the Layer or an open connection keeps the credential, [switch to a new tree](/effect-api-query/guides/switch-cache-owners/#switch-a-layer-owned-tree) instead.

If your app already acquires an HttpApiClient and a runtime, pass them instead of a Layer. See [use a ready client](/effect-api-query/concepts/client-lifecycle/#use-a-ready-client).

Continue with the [React guide](/effect-api-query/guides/react-query/), [your framework](/effect-api-query/integrations/), or a [mutation](/effect-api-query/guides/mutations/). If you reuse inputs or define Schema defaults, see [input handling](/effect-api-query/concepts/data-normalization/).

## Without a framework

The same options work with a QueryClient directly. Without React, import `QueryClient` from `@tanstack/query-core` in `api.ts`. Then save this code as `script.ts` and run it with your TypeScript runner.

```ts
import { http, queryClient } from "./api.ts";

const user = await queryClient.query(
  http.users.get.queryOptions({
    input: { params: { id: 1 }, query: { locale: "en" } },
  })
);
console.log(user.name);
```

It prints the user's name.
