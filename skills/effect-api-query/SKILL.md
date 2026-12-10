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
  library_version: "0.11.0"
sources:
  - "**/examples/contracts/src/*.ts"
  - "**/examples/shared/http-workflows/*.ts*"
  - "e2e/directory-pages.spec.ts"
  - "e2e/http-workflows.spec.ts"
  - "e2e/example-application.ts"
  - "e2e/example-host.ts"
  - "e2e/tanstack-start-http.spec.ts"
  - "e2e/vite-http.spec.ts"
  - "e2e/vite-react.spec.ts"
  - "src/**/*.ts"
  - "src/react/index.tsx"
  - "tsconfig.declarations.json"
  - "tests/**/*.ts"
  - "tests/**/*.tsx"
  - "**/examples/shared/*.ts"
  - "**/examples/shared/demo-write-access.tsx"
  - "**/examples/vite-react/src/lib/*.ts"
  - "**/examples/vite-react/src/main.tsx"
  - "**/examples/vite-react/src/app.tsx"
  - "**/examples/vite-react/vite.config.ts"
  - "**/examples/vite-react/src/components/sections/commands-section.tsx"
  - "**/examples/vite-react/src/components/sections/http-section.tsx"
  - "**/examples/vite-react/src/components/sections/queries-section.tsx"
  - "**/examples/vite-react/src/components/users/user-list.tsx"
  - "**/examples/vite-react/src/components/users/create-user-form.tsx"
  - "**/examples/vite-react/src/components/sections/mutations-section.tsx"
  - "**/examples/shared/ui/effect-error-details.tsx"
  - "**/examples/shared/ui/paged-user-delete-button.tsx"
  - "**/examples/vite-react/tests/*.ts*"
  - "**/examples/tanstack-start/src/lib/*.ts"
  - "**/examples/tanstack-start/src/router.tsx"
  - "**/examples/tanstack-start/src/routes/__root.tsx"
  - "**/examples/tanstack-start/src/routes/http.tsx"
  - "**/examples/tanstack-start/src/routes/index.tsx"
  - "**/examples/tanstack-start/src/components/effect-error-details.tsx"
  - "**/examples/tanstack-start/tests/*.ts*"
  - "**/examples/server/src/*.ts"
  - "**/examples/server/tests/**/*.ts"
  - "GLOSSARY.md"
  - "README.md"
  - "package.json"
  - "pnpm-workspace.yaml"
  - "tests/framework-consumers/package.json"
  - "scripts/*.mts"
  - "scripts/performance/*.mts"
  - "docs/adr/000*.md"
  - "docs/adr/0010-*.md"
  - "docs/adr/0012-*.md"
  - "docs/adr/0014-*.md"
  - "docs/adr/0015-*.md"
  - "docs/adr/002*.md"
  - "docs/adr/003*.md"
  - "docs/adr/0040-*.md"
  - "docs/adr/0042-*.md"
  - "docs/adr/0043-*.md"
  - "docs/adr/0044-*.md"
  - "docs/adr/0045-*.md"
  - "docs/adr/0046-*.md"
  - "docs/adr/0047-*.md"
  - "docs/adr/0048-*.md"
  - "docs/adr/0049-*.md"
  - "docs/adr/0050-*.md"
  - "docs/adr/0051-*.md"
  - "docs/adr/0052-*.md"
  - "docs/adr/0053-*.md"
  - "docs/adr/0054-*.md"
  - "docs/adr/0059-version-and-isolate-generated-query-keys.md"
  - "docs/adr/0060-*.md"
  - "docs/adr/0061-*.md"
  - "docs/adr/0062-*.md"
  - "docs/adr/0064-*.md"
  - "apps/docs/astro.config.mts"
  - "**/apps/docs/src/content/docs/**/*.md"
  - "**/apps/docs/src/content/docs/**/*.mdx"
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

The factory call is synchronous and does not connect. The first execution builds the Layer and the client; later executions share them. Every operation, including `call` and `effect`, receives the Layer context, so the Effect from an RPC `effect()` needs no services.

The root of a Layer-owned tree has `dispose(): Promise<void>`, typed as `LayerOwnedUtils`. It closes the runtime, the client, and every Layer resource. [Drain](#handle-failures-and-cleanup) the tree first, and call it only in tests, at server shutdown or the end of a per-request tree, when you replace the tree after logout or a tenant switch, and in `import.meta.hot.dispose`. React can run effect cleanups and remount, and a disposed tree stays disposed, so keep `dispose` out of components and effect cleanups. Configured copies share the same `dispose`.

If the app already owns a client in a Scope, a ManagedRuntime, or a query owner, pass `client` instead of `layer`. Pass a ManagedRuntime with a `never` layer error as `runtime` if execution needs services. If you pass a runner function, forward its `signal`. That tree has no `dispose`; the app releases the client. Passing `layer` with `client` or `runtime` is a type error and throws `TypeError`.

Import specialist tools from `@ueberbrot/effect-api-query/advanced`: `acquireQueryOwner`, `prepareInput`, `recoverStream`, `consumeEvents`, `runQueryEvents`, `queryEffects`, `QueryClientService`, `QueryClientOperationError`, `createQueryDescriptor`, `QueryDescriptorError`, `bindReactivityInvalidation`, `schemaStructuralSharing`, `fetchStreamSnapshot`, `viewPrefix`, `createQueryFilter`, `createHydrationRegistry`, `queryViewCodec`, `infiniteQueryCodec`, `hydrationCallbacks`, and their option and result types. The root entry point does not export them.

## Build the options

| Task | Builder | Native consumer |
| --- | --- | --- |
| Read decoded data | `queryOptions` | `useQuery` or `queryClient.query` |
| Run a write | `mutationOptions` | `useMutation` or `MutationObserver`. Pass variables to `mutate`. |
| Load pages | `infiniteOptions` | `useInfiniteQuery` or `queryClient.infiniteQuery` |
| Read HTTP status and headers with data | `metadataOptions` | Ordinary query hook or observer |
| Keep ordered stream history (accumulated view) | `streamedOptions` | Ordinary query hook or observer |
| Keep the latest stream value (live view) | `liveOptions` | Ordinary query hook or observer |

Unary RPC and buffered HTTP without multipart support reads, writes, and pages. Buffered multipart HTTP takes `FormData` in a mutation or direct call. Streaming RPC and supported HTTP SSE or NDJSON expose both the accumulated and live views. Pass `{ input, ... }` to input-bearing key and option builders. Omit `input` for operations that take none. Set `maxChunks` to a positive safe integer or `"unbounded"` for accumulated history.

- Keep captured inputs, including nested values, unchanged. The library freezes the encoded key but not the input, so a mutated input can send a different request under the old key. Build new options when input changes.
- Pass native settings to the builder and use the returned key and function together. Use the generated exact key for typed cache reads and writes. Set hashing on QueryClient before use and keep it stable.
- After writes, choose which reads to invalidate. Use each tree’s generated filter when a write affects both adapters.
- When upgrading from the original flat key format, bump persisted key versions and the persisted TanStack cache buster, and discard old snapshots.

| If you need to | Read |
| --- | --- |
| Infer types, wait for input, page, prepare input, batch or recover streams, or trace cleanup | [Query patterns](references/query-patterns.md) |
| Run a leaf directly, classify execution errors, manage cache policies, compose cache operations in Effect, bind Reactivity to invalidation, or retire an owner | [Cache workflows](references/cache-workflows.md) |
| Capture a stream for server rendering, register codecs, hydrate, or transfer a loader selection | [Hydration and SSR](references/hydration-and-ssr.md) |
| Send HTTP credentials or handle a signed-out user | [HTTP authentication](references/http.md#authenticate-requests) |
| Rebuild reactive options, mount providers, use Suspense, or choose transport and versions | [Frameworks and hosts](references/frameworks-and-hosts.md) |

## Handle failures and cleanup

- Catch configuration and key preparation failures where you build the tree or options. Incompatible hashing can also fail during stream execution.
- Read a contract-declared failure with `getDeclaredError(query.error)`. It accepts `null` and returns the single typed failure, or `undefined` for other errors, defects, interruptions, and composite Causes. Name the union with `InferDeclaredError<typeof leaf>`.
- Use `isEffectApiQueryError` for failed Effect Exits from either adapter and `getExecutionCause` to read the original Cause. Runner rejections without an Exit pass through.
- A Layer that fails to build rejects every execution with the Layer error in the Cause, and its type joins the error union. The tree releases the failed build, and the next execution builds the Layer again. After `dispose()`, executions fail with a `UtilsDisposed` configuration defect. A Layer that lacks the protocol or `HttpClient` at runtime fails with an `InvalidRpcClient` or `InvalidHttpClient` configuration defect.
- Drain a tree or owner before you dispose or replace it: stop consumers and new work, cancel its queries, then await accepted mutations, pending preparation, and local cleanup (the stream finalizers that run in this process). Native cancellation can settle before finalizers finish. Use an application command protocol to stop server work.

## Done when

One call type-checks against the installed package under strict settings, and its result and cache behavior work at runtime. If you changed key identity or lifetime, entries stay separate and disposal completes.
