---
name: effect-api-query
description: >-
  Effect RPC or HttpApi with TanStack Query through @ueberbrot/effect-api-query. Use when connecting a contract to TanStack Query; building reads, writes, pages, or streams; filtering, invalidating, or configuring the cache; hydrating server data in the browser; or diagnosing failures, cancellation, client lifetime, or reactive framework options.
license: ISC
metadata:
  purpose: >-
    Derive typed TanStack Query keys and options from Effect RPC and HTTP contracts through a Layer-owned utility tree or a ready client, preserving cache identity, typed filters and execution policies, decoded query views, registered hydration codecs, stream recovery, native framework behavior, and explicit resource lifetime.
  type: core
  library: "@ueberbrot/effect-api-query"
  library_version: "0.13.0"
sources:
  - "src/**/*.ts*"
  - "tests/**/*.ts*"
  - "tests/framework-consumers/package.json"
  - "e2e/*.ts"
  - "scripts/**/*.mts"
  - "**/examples/**/*.ts*"
  - "docs/adr/*.md"
  - "**/apps/docs/src/content/docs/**/*.md*"
  - "apps/docs/astro.config.mts"
  - "GLOSSARY.md"
  - "README.md"
  - "package.json"
  - "pnpm-workspace.yaml"
  - "tsconfig.declarations.json"
---

# Use effect-api-query

## Set up the client

The installed package manifest gives the version and peer ranges. To choose dependencies or connect a framework, router, or worker, read [frameworks and hosts](references/frameworks-and-hosts.md).

Import the factories from `@ueberbrot/effect-api-query` and create one Layer-owned utility tree at module level, with the QueryClient beside it. Pass the whole contract that the backend serves: merge RPC domain groups with `UsersRpcs.merge(OrdersRpcs)`, or add every group to one `HttpApi`. Dotted RPC tags and HTTP groups become nested leaves, such as `rpc.users.get` and `http.orders.list`. Create another tree only for another endpoint or service. Keep contract identifiers literal.

Create the QueryClient with `defaultOptions: { queries: { retry: retryExecutionError() } }`. In the browser, TanStack retries every failed query three times by default; `retryExecutionError()` retries only transient transport failures, so a declared error such as `NotFound` shows at once. To retry your own errors as well, call `isRetryableFailure` inside `shouldRetry` ([execution failures](references/cache-workflows.md#classify-execution-failures)).

| Contract | Factory call | The Layer provides | Setup |
| --- | --- | --- | --- |
| Effect RPC group | `createRpcQueryUtils(AppRpcs, { layer })` | `RpcClient.Protocol`, client middleware, payload Schema services | [RPC](references/rpc.md) |
| Effect HttpApi | `createHttpApiQueryUtils(AppApi, { layer, baseUrl })` | `HttpClient.HttpClient`, client middleware, Schema services | [HTTP](references/http.md) |

In React, render only TanStack's `QueryClientProvider`; the library needs no provider. For a key namespace, pass a non-empty JSON tuple as `keyPrefix`. Put a safe identity (a non-secret tenant, user, or backend identifier) in it for anything that changes results. Credentials belong in the Layer or client.

The factory call is synchronous and does not connect. The first execution builds the Layer and the client; later executions share them. Every operation, including `call` and `effect`, receives the Layer context, so the results of an RPC `effect()` and `toStream()` need no services.

The root of a Layer-owned tree, typed as `LayerOwnedUtils`, has `dispose(options?): Promise<void>` and `Symbol.asyncDispose`. `dispose()` [drains](#handle-failures-and-cleanup) the tree by itself: it rejects new executions, interrupts the queries and streams the tree started, waits up to 5 seconds for their finalizers and without a limit for its mutations and `call` executions whose `mutationFn` or `call` already started, then closes the runtime, the client, and every Layer resource. `dispose({ timeoutMs })` interrupts mutations and calls still running after `timeoutMs` milliseconds and stops waiting for query and stream finalizers; it accepts 0 to 2147483647 or `Infinity` (no limit) and rejects other values with `TypeError`. It replaces the 5 seconds, so raise it if a query or stream finalizer needs longer. Do not await `dispose()` in a mutation interceptor before `next()`, because each waits for the other. `dispose()` still loses a mutation that waits in an interceptor if nothing has built the client yet, if the interceptor needs another operation of the same tree, or if `timeoutMs` ends first. It also refuses a TanStack `retry` that starts after `dispose()`. Finalizers of interrupted mutations and calls get 5 more seconds, and Layer release has no limit. Repeated calls share one outcome, and configured copies share the same `dispose`. The QueryClient stays as it is, so unmount consumers first and clear a cache you will not reuse.

Dispose a Layer-owned tree only when its owner ends, with the matching recipe:

| Owner that ends | Recipe |
| --- | --- |
| Test or script | `await using rpc = createRpcQueryUtils(AppRpcs, { layer })`, or `await rpc.dispose()` in `afterEach` |
| Server request that sends the user's token | [Per-request tree](references/hydration-and-ssr.md#create-a-tree-for-each-server-request) |
| Server process | `await rpc.dispose({ timeoutMs })` at shutdown |
| Tenant, or signed-in user whose credential the Layer fixes ([otherwise reset](references/http.md#authenticate-requests)) | [Switch a Layer-owned tree](references/cache-workflows.md#switch-a-layer-owned-tree), creating the new tree first |
| Vite module on hot reload | [Hot reload](references/frameworks-and-hosts.md#dispose-during-hot-reload) |

`await using` needs TypeScript 5.2 or later and the `esnext.disposable` lib or `@types/node`. React can run effect cleanups and remount, and a disposed tree stays disposed, so keep `dispose` out of components and effect cleanups.

If the app already owns a client in a Scope, a ManagedRuntime, or a query owner, pass `client` instead of `layer`. Pass a ManagedRuntime with a `never` layer error as `runtime` if execution needs services. If you pass a runner function, forward its `signal`. That tree has no `dispose`; drain it, then the app releases the client. Passing `layer` with `client` or `runtime` is a type error and throws `TypeError`.

Import specialist tools from `@ueberbrot/effect-api-query/advanced`: `acquireQueryOwner`, `prepareInput`, `recoverStream`, `runQueryEvents`, `queryEffects`, `QueryClientService`, `QueryClientOperationError`, `bindReactivityInvalidation`, `fetchStreamSnapshot`, `viewPrefix`, `createQueryFilter`, `createHydrationRegistry`, `queryViewCodec`, `infiniteQueryCodec`, `hydrationCallbacks`, and their option and result types. The root entry point does not export them.

## Build the options

| Task | Builder | Native consumer |
| --- | --- | --- |
| Read decoded data | `queryOptions` | `useQuery` or `queryClient.query` |
| Run a write | `mutationOptions` | `useMutation` or `MutationObserver`. Pass variables to `mutate`. |
| Load pages | `infiniteOptions` | `useInfiniteQuery` or `queryClient.infiniteQuery` |
| Read HTTP status and headers with data | `metadataOptions` | Ordinary query hook or observer |
| Keep ordered stream history (accumulated streamed query) | `streamedOptions` | Ordinary query hook or observer |
| Keep the latest stream value (live query) | `liveOptions` | Ordinary query hook or observer |

Unary RPC and buffered HTTP without multipart support reads, writes, and pages. Buffered multipart HTTP takes `FormData` in a mutation or direct call. Streaming RPC and supported HTTP SSE or NDJSON support both accumulated streamed queries and live queries. Pass `{ input, ... }` to input-bearing key and option builders. Omit `input` for operations that take none. Set `maxChunks` to a positive safe integer or `"unbounded"` for accumulated history.

- Keep captured inputs, including nested values, unchanged. The library freezes the encoded key but not the input, so a mutated input can send a different request under the old key. Build new options when input changes.
- Pass native settings to the builder and use the returned key and function together. Use the generated exact key for typed cache reads and writes, including [optimistic writes](references/cache-workflows.md#write-one-entity-optimistically). Set hashing on QueryClient before use and keep it stable.
- For a stream, observe one view per screen: each view runs its own execution. For the latest value with history, read the last element of one `streamedOptions` result. Keep `staleTime` off `live` and `streamed` views ([why and how](references/query-patterns.md#keep-staletime-off-stream-views)). Read [stream views](references/query-patterns.md#choose-a-stream-view) for both recipes.
- Declare the reads that a write changes with `configureUtils(rpc.users.create, { mutation: { invalidates: [rpc.users] } })` ([targets and limits](references/cache-workflows.md#configure-shared-behavior)). List targets of both trees when a write affects both adapters.

| If you need to | Read |
| --- | --- |
| Infer types, wait for input, page, prepare input, batch or recover streams, or trace cleanup | [Query patterns](references/query-patterns.md) |
| Run a leaf directly, classify execution errors, follow `Retry-After`, manage cache policies, compose cache operations in Effect, bind Reactivity to invalidation, or retire an owner | [Cache workflows](references/cache-workflows.md) |
| Capture a stream for server rendering, register codecs, or hydrate | [Hydration and SSR](references/hydration-and-ssr.md) |
| Send HTTP credentials or handle a signed-out user | [HTTP authentication](references/http.md#authenticate-requests) |
| Rebuild reactive options, mount providers, use Suspense, test queries, or choose transport and versions | [Frameworks and hosts](references/frameworks-and-hosts.md) |

## Handle failures and cleanup

- Catch configuration and key preparation failures where you build the tree or options. Incompatible hashing can also fail during stream execution.
- Read a contract-declared failure with `getDeclaredError(query.error)`. It accepts `null` and returns the single typed failure, or `undefined` for other errors, defects, interruptions, and composite Causes. Name the union with `InferDeclaredError<typeof leaf>`.
- Use `isEffectApiQueryError` for failed Effect Exits from either adapter and `getExecutionCause` to read the original Cause. Runner rejections without an Exit pass through.
- A Layer that fails to build rejects every execution with the Layer error in the Cause, and its type joins the error union. The tree releases the failed build, and the next execution builds the Layer again. After `dispose()`, executions fail with a `UtilsDisposed` configuration defect. A Layer that lacks the protocol or `HttpClient` at runtime fails with an `InvalidRpcClient` or `InvalidHttpClient` configuration defect.
- To drain a tree or owner, stop consumers and new work, cancel its queries, then await accepted mutations, pending preparation, and local cleanup (the stream finalizers that run in this process). `dispose()` on a query owner drains the work it tracks, as `dispose()` on a Layer-owned tree does. Drain by hand before you release a ready client, and for work no tree tracks: Effects and Streams you run from `effect()` and `toStream()`, stream captures, and snapshot preparation. Native cancellation can settle before finalizers finish. Use an application command protocol to stop server work.

## Done when

One call type-checks against the installed package under strict settings, and its result and cache behavior work at runtime. If you changed key identity or lifetime, entries stay separate, `dispose()` resolves, and no mounted consumer fails with `UtilsDisposed`.
