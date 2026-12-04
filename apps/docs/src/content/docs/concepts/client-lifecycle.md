---
title: Client Lifecycle
description: Let a utility tree own its client through a Layer, or pass a ready client that your app owns.
---

A utility tree runs requests through an Effect client. The tree can own that client, or your app can acquire the client and pass it in.

## Let the tree own the client

Pass a Layer to the factory. The tree builds the client from the Layer and owns the result.

- For RPC, the Layer must provide `RpcClient.Protocol`. It must also provide the client middleware and the services that the payload Schemas need.
- For HTTP, the Layer must provide `HttpClient.HttpClient`. It must also provide the middleware clients and the services that the Schemas need.

The factory call is synchronous and does not connect, so you can create the tree at module level. The first execution builds the Layer. A query, mutation, `call`, and `effect` are all executions. The tree builds the Layer once and shares the client with every later execution.

In a browser app, the tree lives as long as the page. You do not close it. The tree also has `dispose(): Promise<void>` for the few cases that need cleanup. See [when to call dispose()](#when-to-call-dispose).

If the Layer fails to build, executions reject with `EffectRpcQueryError` or `EffectHttpApiQueryError`. The Layer error is inside the Cause. The tree releases the failed build, so the next execution builds the Layer again. TanStack retries can therefore recover from a temporary failure. After `dispose()`, every execution fails with a `UtilsDisposed` configuration defect. The inferred error types include the Layer error. If the Layer type is correct but the protocol or `HttpClient` is missing at runtime, the Cause contains a defect. The defect is `EffectRpcQueryConfigError` with code `InvalidRpcClient`, or `EffectHttpApiQueryConfigError` with code `InvalidHttpClient`.

## When to call dispose()

`dispose()` closes the runtime, the client, and every resource that the Layer acquired. Call it only in these cases:

- In tests, in `afterEach` or `afterAll`.
- When a server shuts down, or at the end of a request if you create a tree for each request.
- When you replace a tree, for example after a logout or a tenant switch.
- In `import.meta.hot.dispose` during development, so hot reload does not keep old clients open.

Never call `dispose()` from a component or a `useEffect` cleanup. React can run cleanups and mount components again, and the tree must stay usable.

A second call does nothing. Do not run requests after `dispose()`. A copy from `configureUtils` has the same `dispose`, so dispose of the tree once.

Before you call it, stop consumers and cancel queries. Wait for local stream cleanup and accepted mutations, and clear the cache if it will not be used again.

## Use a ready client

Pass `client`, and optionally `runtime`, when your app already manages the client lifetime. For example, the client can live in an existing Effect Scope, a ManagedRuntime, or a [query owner](/effect-api-query/guides/switch-cache-owners/#opt-in-owner-helper). The tree then has no `dispose`, and your app releases the client. You cannot pass `layer` together with `client` or `runtime`. TypeScript rejects it, and the factory throws a `TypeError`.

With a ready client, use this order:

1. Acquire the RPC or HTTP client and the services it needs.
2. Create the QueryClient and utility tree for that owner.
3. Keep these resources alive while queries, streams, or mutations use them.
4. Stop consumers and cancel queries. Wait for local stream cleanup and accepted mutations. Clear the cache, then release the client and runtime.

## Choose an owner for each environment

Give each server request its own QueryClient. A module-level tree can serve many requests if its Layer holds no per-user credentials. Keep browser resources alive for the lifetime of the app or cache owner. A browser window and a dedicated worker each own their own client, runner, Scope, and QueryClient. Wait for local cleanup before you terminate a worker.

## HTTP clients and execution services

With a ready client, service-free Effects use the default runner. If the client, request encoder, or response decoder needs services, pass a ManagedRuntime as `runtime`. Its layer must have a `never` error type. If you pass a runner function, forward its options so query cancellation reaches Effect. A custom key encoder only builds cache identity. Supply execution services separately.

Set authentication and request middleware on the HTTP client before passing it to the factory. With a Layer, use `transformClient` or provide the middleware in the Layer. If middleware changes results by user or tenant, include a safe identifier in `keyPrefix`. See the [HTTP factory](/effect-api-query/reference/http-factory/) for request input and key encoders.

## Request-local RPC configuration

Pass `rpcOptions` for one RPC request, for example to set a header or the stream buffer size. Its `context` stays on the client. The supplied runner still provides execution services.

## Stream creation and consumption

The runner calls `Stream.toAsyncIterableEffect` for accumulated and live queries. It returns the iterable before Query Core starts pulling values. Those pulls use the Effect `Context` captured at creation. Keep its services and the client's Scope alive until consumption ends.

To trace or retry consumption, wrap the ready client's stream. Preserve its request options, value and error types, and HTTP response mode. Use a stream finalizer for cleanup.

A timer, span, finalizer, or retry around iterable creation only covers setup. A retry in Query options reruns the query function and creates another iterable. See [retry queries](/effect-api-query/guides/retry-queries/#set-defaults-deliberately) to choose where retries belong.

`cancelQueries` can settle while the iterator is still cleaning up. Wait for the resource's completion signal before you release it. Wait for mutations separately because they have no query abort signal.

For server rendering, await [fetchStreamSnapshot](/effect-api-query/guides/stream-snapshots/) from `@ueberbrot/effect-api-query/advanced` before you dehydrate the cache or dispose of the client. The helper waits for local iterator cleanup. Use an application acknowledgement if you need proof of remote completion.

To register resources and wait for local work during retirement, use the optional [query owner helper](/effect-api-query/guides/switch-cache-owners/#opt-in-owner-helper). See the [React setup](/effect-api-query/guides/react-query/) for a complete app with a Layer-owned tree.
