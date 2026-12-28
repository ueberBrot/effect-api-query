---
title: RPC Quick Start
description: Show a typed RPC query in React with a Layer-owned utility tree and TanStack Query.
---

Show the name of user 1 in a React app. [Install the package](/effect-api-query/getting-started/installation/) first. The example needs a server that implements `AppRpcs` at `http://localhost:3000/rpc` with the Effect JSON RPC protocol. The server must have a user with ID 1.

If you want to try the library with a server included, [run a complete example](/effect-api-query/examples/).

## Share the contract

Save the contract as `rpc-contract.ts`. Import it in both your server and client. Define one group for each domain, then merge them into the contract that the server serves.

```ts
import { Effect, Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

const User = Schema.Struct({ id: Schema.Int, name: Schema.String });
const Order = Schema.Struct({ id: Schema.Int, total: Schema.Finite });

const UsersRpcs = RpcGroup.make(
  Rpc.make("users.get", {
    payload: {
      id: Schema.Int,
      locale: Schema.String.pipe(
        Schema.withConstructorDefault(Effect.succeed("en"))
      ),
    },
    success: User,
  }),
  Rpc.make("users.create", {
    payload: { name: Schema.String },
    success: User,
  })
);

const OrdersRpcs = RpcGroup.make(
  Rpc.make("orders.list", {
    payload: { userId: Schema.Int },
    success: Schema.Array(Order),
  })
);

export const AppRpcs = UsersRpcs.merge(OrdersRpcs);
```

## Create the utilities

Install React, React DOM, and `@tanstack/react-query`. Save this code as `api.ts`. If your server uses another address, change the RPC endpoint.

```ts
import { QueryClient } from "@tanstack/react-query";
import {
  createRpcQueryUtils,
  retryExecutionError,
} from "@ueberbrot/effect-api-query";
import { Layer } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";

import { AppRpcs } from "./rpc-contract.ts";

const protocol = RpcClient.layerProtocolHttp({
  url: "http://localhost:3000/rpc",
}).pipe(
  Layer.updateService(HttpClient.HttpClient, HttpClient.filterStatusOk),
  Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer])
);

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: retryExecutionError() } },
});

export const rpc = createRpcQueryUtils(AppRpcs, { layer: protocol });
```

Pass the whole contract that the server serves at that endpoint, not one domain group. Dotted RPC tags become the nesting, so `users.get` becomes `rpc.users.get` and `orders.list` becomes `rpc.orders.list`. The tree builds each leaf on first access, so a large contract costs little. Create a separate tree only for a separate endpoint or service.

The Layer provides the RPC protocol over HTTP with JSON serialization. If the contract has streams, use [NDJSON on both sides](/effect-api-query/guides/streaming/#stream-rpcs-over-http). `filterStatusOk` turns a response such as 404 or 502 into an error with the status. Without it, you only see `Error decoding HTTP response`. The factory does not connect yet, so `queryClient` and `rpc` can live at module level. The first query builds the Layer and the RPC client.

`retryExecutionError()` tells TanStack Query which failed queries to retry. It retries a transport failure, such as a lost connection, a timeout, or a 502 from a gateway, up to three times. A declared error, such as `NotFound`, shows at once, because another attempt gets the same answer. See [retry queries](/effect-api-query/guides/retry-queries/).

## Show a user

Save this code as `main.tsx`. It renders user 1 and the number of their orders in the `root` element of your HTML page.

```tsx
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";

import { queryClient, rpc } from "./api.ts";

const User = ({ id }: { readonly id: number }) => {
  const user = useQuery(rpc.users.get.queryOptions({ input: { id } }));
  if (user.isPending) {
    return <p>Loading…</p>;
  }
  if (user.isError) {
    return <p role="alert">Could not load the user.</p>;
  }
  return <h1>{user.data.name}</h1>;
};

const OrderCount = ({ userId }: { readonly userId: number }) => {
  const orders = useQuery(rpc.orders.list.queryOptions({ input: { userId } }));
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

`queryOptions` returns native options for `useQuery`. The payload Schema supplies the default locale for `{ id }`. The QueryClient caches the decoded user.

The tree lives as long as the page, so you do not close it. See [when to call dispose()](/effect-api-query/concepts/client-lifecycle/#when-to-call-dispose) for the cases that need cleanup.

Use a `keyPrefix` that includes a safe user or tenant identifier if the response depends on that identity. Keep credentials out of the key. [Cache keys and filters](/effect-api-query/guides/cache-filters/) shows how to target cached results.

If your app already acquires an RPC client in its own Scope, pass that client instead of a Layer. See [use a ready client](/effect-api-query/concepts/client-lifecycle/#use-a-ready-client).

## Authenticate requests

For RPC over HTTP, set the header with `transformClient`. The function runs for each HTTP request, so a new token applies to the next request.

```ts
import { createRpcQueryUtils } from "@ueberbrot/effect-api-query";
import { Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";

import { AppRpcs } from "./rpc-contract.ts";

const withToken = HttpClient.mapRequest((request) => {
  const token = sessionStorage.getItem("token");
  return token === null
    ? request
    : HttpClientRequest.bearerToken(request, token);
});

const protocol = RpcClient.layerProtocolHttp({
  url: "http://localhost:3000/rpc",
  transformClient: withToken,
}).pipe(
  Layer.updateService(HttpClient.HttpClient, HttpClient.filterStatusOk),
  Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer])
);

export const rpc = createRpcQueryUtils(AppRpcs, { layer: protocol });
```

Without a token, the client sends the request without the header. Replace `sessionStorage` with the place where your app keeps its token. If a different user signs in, [reset the queries](/effect-api-query/getting-started/http-quick-start/#change-the-signed-in-user).

Continue with the [React guide](/effect-api-query/guides/react-query/), [your framework](/effect-api-query/integrations/), or a [mutation](/effect-api-query/guides/mutations/). If you reuse inputs or define Schema defaults, see [input handling](/effect-api-query/concepts/data-normalization/).

## Without a framework

The same options work with a QueryClient directly. Without React, import `QueryClient` from `@tanstack/query-core` in `api.ts`. Then save this code as `script.ts` and run it with your TypeScript runner.

```ts
import { queryClient, rpc } from "./api.ts";

const user = await queryClient.query(
  rpc.users.get.queryOptions({ input: { id: 1 } })
);
console.log(user.name);
```

It prints the user's name.
