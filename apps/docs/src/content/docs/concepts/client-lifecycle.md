---
title: Client Lifecycle
description: Let a utility tree own its client through a Layer, or pass a ready client that your app owns.
---

A utility tree runs requests through an Effect client. The tree can own that client, or your app can acquire the client and pass it in.

## Let the tree own the client

Pass a Layer to the factory. The tree builds the client from the Layer and owns the result.

- For RPC, the Layer must provide `RpcClient.Protocol`. It must also provide the client middleware and the services that the payload Schemas need.
- For HTTP, the Layer must provide `HttpClient.HttpClient`. It must also provide the middleware clients and the services that the Schemas need.

The factory call is synchronous and does not connect, so you can create the tree at module level. The first execution builds the Layer. A query, mutation, `call`, `effect`, and `toStream` are all executions. The tree builds the Layer once and shares the client with every later execution.

In a browser app, the tree lives as long as the page. You do not close it. The tree also has `dispose(options?): Promise<void>` and `Symbol.asyncDispose` for the few cases that need cleanup. See [when to call dispose()](#when-to-call-dispose).

If the Layer fails to build, executions reject with `EffectRpcQueryError` or `EffectHttpApiQueryError`. The Layer error is inside the Cause. The tree releases the failed build, so the next execution builds the Layer again. TanStack retries can therefore recover from a temporary failure. After you call `dispose()`, every new execution fails with a `UtilsDisposed` configuration defect. The inferred error types include the Layer error. If the Layer type is correct but the protocol or `HttpClient` is missing at runtime, the Cause contains a defect. The defect is `EffectRpcQueryConfigError` with code `InvalidRpcClient`, or `EffectHttpApiQueryConfigError` with code `InvalidHttpClient`.

## When to call dispose()

Call `dispose()` only in these cases:

- In tests, in `afterEach` or `afterAll`.
- When a server shuts down, or at the end of a request if you [create a tree for each request](#create-a-tree-for-each-server-request).
- When you replace a tree, for example on a [tenant switch](/effect-api-query/guides/switch-cache-owners/#switch-a-layer-owned-tree).
- In `import.meta.hot.dispose` during development, so hot reload does not keep old clients open. See [dispose during hot reload](#dispose-during-hot-reload).

Never call `dispose()` from a component or a `useEffect` cleanup. React can run cleanups and mount components again, and the tree must stay usable.

### What dispose() does

`dispose()` drains the tree before it closes the client:

1. It rejects new executions with a `UtilsDisposed` defect.
2. It interrupts the running query, infinite, metadata, live, and streamed executions that this tree started.
3. It waits for the mutations and direct `call` executions of this tree that already started. A mutation starts when `mutationFn` starts, so a mutation that waits in an interceptor counts too.
4. It waits up to 5 seconds for the finalizers of the interrupted executions, because they can use Layer services.
5. It closes the runtime, the client, and every resource that the Layer acquired.

A mutation whose `mutationFn` already started therefore finishes before the client closes. TanStack Query can also accept a mutation and start it later. This happens when a mutation waits behind an earlier one with the same `scope.id`, when a mutation is paused offline, or when you call `mutate()` just before `dispose()`. Such a mutation starts after step 1, so it fails with `UtilsDisposed`. So does a TanStack `retry` of a mutation after `dispose()`.

A mutation that waits in an interceptor also fails in these cases:

- No execution has built the client yet, so `dispose()` closes at once.
- The interceptor calls another operation of the same tree after `dispose()`.
- The interceptor waits for a query of the same tree, which `dispose()` interrupts.
- The interceptor still waits when `timeoutMs` ends.

To keep these mutations, wait until the tree has no pending mutations before you call `dispose()`. See [switch a Layer-owned tree](/effect-api-query/guides/switch-cache-owners/#switch-a-layer-owned-tree). An interrupted query fails with `EffectRpcQueryError` or `EffectHttpApiQueryError`. Its Cause holds only the interruption and no error. The tree does not track Effects and Streams that you run from `effect()` and `toStream()`, so interrupt them first.

The wait for mutations and calls has no limit. To set one, pass `timeoutMs`. After that many milliseconds, `dispose` interrupts the mutations and calls that still run, and it no longer waits for the finalizers of queries and streams.

```ts
await rpc.dispose({ timeoutMs: 5000 });
```

`timeoutMs` accepts `Infinity` and the whole range from 0 to 2147483647. `Infinity` means no limit. For any other value, the promise from `dispose` rejects with a `TypeError`, and the tree stays usable.

`timeoutMs` replaces the 5 seconds that query and stream finalizers have, so a larger value or `Infinity` gives a slow finalizer more time. A query that waits for a WebSocket that is not connected delays `dispose` by up to one second, because Effect's RPC client tries to send the interrupt.

The finalizers of interrupted mutations and calls have 5 more seconds after `timeoutMs`. The release of the Layer comes after that and has no limit, because Effect runs the release of your own resources to the end.

Do not await `dispose()` in a mutation interceptor before `next()`. The mutation then waits for `dispose`, and `dispose` waits for the mutation until `timeoutMs` ends the wait. After `next()` you can await it, because the request is done.

A second call shares the outcome of the first, and it can pass a shorter `timeoutMs`. A copy from `configureUtils` has the same `dispose`, so dispose of the tree once.

`dispose()` does not touch the QueryClient. Unmount consumers first, and clear the cache if you do not use it again.

### Release a tree at the end of a block

A Layer-owned tree implements `Symbol.asyncDispose`. Declare it with `await using`, and the tree calls `dispose()` when the block exits, also after an error. `protocol` is the Layer from the [RPC quick start](/effect-api-query/getting-started/quick-start/#create-the-utilities).

```ts
export const printUser = async (id: number) => {
  await using rpc = createRpcQueryUtils(AppRpcs, { layer: protocol });
  const user = await rpc.users.get.call({ input: { id } });
  console.log(user.name);
};
```

`await using` passes no `timeoutMs`, so it waits for every mutation and call. It needs TypeScript 5.2 or later, and the `esnext.disposable` lib or `@types/node`.

### Dispose during hot reload

In a Vite app, dispose of the module-level tree when Vite replaces the module.

```ts
if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot?.invalidate());
  import.meta.hot.dispose(() => rpc.dispose());
}
```

Vite runs the `dispose` callback only for a module that accepts its own updates, so the snippet calls `accept` too. The old client closes, and `invalidate` passes the update on to the modules that import the tree. This is for browser modules only. TypeScript knows `import.meta.hot` only with the Vite client types. Add `"vite/client"` to `types` in `tsconfig.json`, or add `/// <reference types="vite/client" />` to a `.d.ts` file.

## Use a ready client

Pass `client`, and optionally `runtime`, when your app already manages the client lifetime. For example, the client can live in an existing Effect Scope, a ManagedRuntime, or a [query owner](/effect-api-query/guides/switch-cache-owners/#opt-in-owner-helper). The tree then has no `dispose`, and your app releases the client. You cannot pass `layer` together with `client` or `runtime`. TypeScript rejects it, and the factory throws a `TypeError`.

With a ready client, use this order:

1. Acquire the RPC or HTTP client and the services it needs.
2. Create the QueryClient and utility tree for that owner.
3. Keep these resources alive while queries, streams, or mutations use them.
4. Stop consumers and cancel queries. Wait for local stream cleanup and accepted mutations. Clear the cache, then release the client and runtime.

A ready client does not drain for you. Only a Layer-owned tree drains in `dispose()`.

## Choose an owner for each environment

Give each server request its own QueryClient. A module-level tree can serve many requests if its Layer holds no per-user credentials. If a request sends the user's token, [create a tree for that request](#create-a-tree-for-each-server-request). Keep browser resources alive for the lifetime of the app or cache owner. A browser window and a dedicated worker each own their own client, runner, Scope, and QueryClient. Wait for local cleanup before you terminate a worker.

## Create a tree for each server request

A server handler that calls the API with the user's token creates its own tree. Keep the token and the user's data out of module scope. A module-level registry is safe because it holds no user data.

This handler uses `AccountApi` and `Auth` from the [HTTP quick start](/effect-api-query/getting-started/http-quick-start/#authenticate-requests). Export them from `account-contract.ts`. Replace `readSessionToken` with your session lookup.

```ts
import { QueryClient } from "@tanstack/query-core";
import {
  createContractHydrationRegistry,
  createHttpApiQueryUtils,
  dehydrateQueries,
} from "@ueberbrot/effect-api-query";
import { Effect, Layer, Redacted } from "effect";
import { FetchHttpClient, HttpStatus } from "effect/http";
import { HttpApiMiddleware } from "effect/http-api";

import { AccountApi, Auth } from "./account-contract.ts";

const registry = createContractHydrationRegistry(AccountApi);

export const renderAccount = async (request: Request) => {
  const token = readSessionToken(request);
  if (token === undefined) {
    return new Response(null, {
      status: HttpStatus.fromLiteral("Unauthorized"),
    });
  }
  await using http = createHttpApiQueryUtils(AccountApi, {
    baseUrl: "http://localhost:3000",
    layer: Layer.merge(
      FetchHttpClient.layer,
      HttpApiMiddleware.layerClientSecurity(
        Auth,
        "bearer",
        Effect.succeed(Redacted.make(token))
      )
    ),
  });
  const queryClient = new QueryClient();
  await queryClient.prefetchQuery(http.me.get.queryOptions());
  return Response.json(await dehydrateQueries(queryClient, registry));
};
```

Each request gets its own tree, Layer, and QueryClient, so one user never sees the data of another. `dehydrateQueries` encodes the successful queries. The browser restores them with `hydrateQueries` and a registry from the same contract and `keyPrefix`. When the handler returns, `await using` disposes of the tree and closes its client.

## HTTP clients and execution services

With a ready client, service-free Effects use the default runner. If the client, request encoder, or response decoder needs services, pass a ManagedRuntime as `runtime`. Its layer must have a `never` error type. If you pass a runner function, forward its options so query cancellation reaches Effect. A custom key encoder only builds cache identity. Supply execution services separately.

Set authentication and request middleware on the HTTP client before passing it to the factory. With a Layer, use `transformClient` or provide the middleware in the Layer. If middleware changes results by user or tenant, include a safe identifier in `keyPrefix`. See the [HTTP factory](/effect-api-query/reference/http-factory/) for request input and key encoders.

## Request-local RPC configuration

Pass `rpcOptions` for one RPC request, for example to set a header or the stream buffer size. Its `context` stays on the client. The supplied runner still provides execution services.

## Stream execution

For accumulated and live queries, the runner runs the whole fetch: the source, the publications, and the cleanup. It must stop when its `signal` aborts. Keep its services and the client's Scope alive until it ends.

A timeout, span, retry, or concurrency limit in the runner therefore covers the whole stream. A timeout ends a healthy live stream, and an open stream holds its permit. To cover only part of a stream, wrap the ready client's stream. Preserve its request options, value and error types, and HTTP response mode. A retry in Query options runs the query function again. See [retry queries](/effect-api-query/guides/retry-queries/#set-defaults-deliberately) to choose where retries belong.

`cancelQueries` can settle while the stream is still cleaning up. Wait for the resource's completion signal before you release it. Wait for mutations separately because they have no query abort signal.

For server rendering, await [fetchStreamSnapshot](/effect-api-query/guides/stream-snapshots/) from `@ueberbrot/effect-api-query/advanced` before you dehydrate the cache or dispose of the client. The helper waits for local stream cleanup. Use an application acknowledgement if you need proof of remote completion.

To register resources and wait for local work during retirement, use the optional [query owner helper](/effect-api-query/guides/switch-cache-owners/#opt-in-owner-helper). See the [React setup](/effect-api-query/guides/react-query/) for a complete app with a Layer-owned tree.
