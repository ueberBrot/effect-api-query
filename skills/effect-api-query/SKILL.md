---
name: effect-api-query
description: >-
  Use when integrating Effect RPC or HttpApi with TanStack Query through effect-api-query. Covers typed reads, writes, pagination, streams, cache filters and policies, and server-to-browser hydration. Use it to diagnose failures, cancellation, client lifetime, or reactive framework options.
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

1. Read the installed package manifest for the version and peer ranges. If you are choosing dependencies or connecting a framework, router, or worker, read [frameworks and hosts](references/frameworks-and-hosts.md).
2. Create a Layer-owned utility tree at module level. Pass the whole contract that the backend serves: merge RPC domain groups with `UsersRpcs.merge(OrdersRpcs)`, or add every group to one `HttpApi`. Dotted RPC tags and HTTP groups become nested leaves, such as `rpc.users.get` and `http.orders.list`. Create another tree only for another endpoint or service.

   | Contract | Factory call | The Layer provides | Setup |
   | --- | --- | --- | --- |
   | Effect RPC group | `createRpcQueryUtils(AppRpcs, { layer })` | `RpcClient.Protocol`, client middleware, payload Schema services | [RPC](references/rpc.md) |
   | Effect HttpApi | `createHttpApiQueryUtils(AppApi, { layer, baseUrl })` | `HttpClient.HttpClient`, client middleware, Schema services | [HTTP](references/http.md) |

3. Import the factories from `@ueberbrot/effect-api-query`. Keep contract identifiers literal. Create the QueryClient beside the tree. In React, render only TanStack's `QueryClientProvider`; the library needs no provider.
4. If you need a key namespace, supply a non-empty JSON tuple as `keyPrefix`. Include safe values for any tenant, user, or backend identity that changes results. Keep credentials in the Layer or client.

The factory call is synchronous and does not connect. The first execution builds the Layer and the client; later executions share them. Every operation, including `call` and `effect`, receives the Layer context, so the Effect from an RPC `effect()` needs no services.

The root of a Layer-owned tree has `dispose(): Promise<void>`, typed as `LayerOwnedUtils`. It closes the runtime, the client, and every Layer resource. Call it only in tests, at server shutdown or the end of a per-request tree, when you replace the tree after logout or a tenant switch, and in `import.meta.hot.dispose`. Never call it from a component or an effect cleanup, because React can run cleanups and remount. Configured copies share the same `dispose`.

If the app already owns a client in a Scope, a ManagedRuntime, or a query owner, pass `client` instead of `layer`. Pass a ManagedRuntime with a `never` layer error as `runtime` if execution needs services. If you pass a runner function, forward its `signal`. That tree has no `dispose`; the app releases the client. Passing `layer` with `client` or `runtime` is a type error and throws `TypeError`.

Import specialist tools from `@ueberbrot/effect-api-query/advanced`: `acquireQueryOwner`, `prepareInput`, `recoverStream`, `consumeEvents`, `runQueryEvents`, `queryEffects`, `QueryClientService`, `QueryClientOperationError`, `createQueryDescriptor`, `QueryDescriptorError`, `bindReactivityInvalidation`, `schemaStructuralSharing`, `fetchStreamSnapshot`, `viewPrefix`, `createQueryFilter`, `createHydrationRegistry`, `queryViewCodec`, `infiniteQueryCodec`, `hydrationCallbacks`, and their option and result types. The root entry point does not export them.

## Build the options

| Task | Builder | Native consumer |
| --- | --- | --- |
| Read decoded data | `queryOptions` | `useQuery` or `queryClient.query` |
| Run a write | `mutationOptions` | `useMutation` or `MutationObserver`. Pass variables to `mutate`. |
| Load pages | `infiniteOptions` | `useInfiniteQuery` or `queryClient.infiniteQuery` |
| Read HTTP status and headers with data | `metadataOptions` | Ordinary query hook or observer |
| Keep ordered stream history | `streamedOptions` | Ordinary query hook or observer |
| Keep the latest stream value | `liveOptions` | Ordinary query hook or observer |

Unary RPC and buffered HTTP without multipart support reads, writes, and pages. Buffered multipart HTTP takes `FormData` in a mutation or direct call. Streaming RPC and supported HTTP SSE or NDJSON expose both stream views. Pass `{ input, ... }` to input-bearing key and option builders. Omit `input` for operations that take none. Set `maxChunks` to a positive safe integer or `"unbounded"` for accumulated history.

- Keep captured inputs unchanged. Mutating input can send a different request under the old key. Build new options when input changes.
- Pass native settings to the builder and use the returned key and function together. Use a generated concrete key for typed cache reads and writes. Set hashing on QueryClient before use and keep it stable.
- After writes, choose which reads to invalidate. Native invalidation marks entries stale and refetches active matches by default. Use each tree’s generated filter when a write affects both adapters. Bump persisted key versions when upgrading from the original flat key format.

Read the reference for the task at hand.

| If you need to | Read |
| --- | --- |
| Infer types, wait for input, page, prepare input, batch or recover streams, or trace cleanup | [Query patterns](references/query-patterns.md) |
| Run a leaf directly, classify execution errors, manage cache policies, compose cache operations in Effect, bind Reactivity to invalidation, or retire an owner | [Cache workflows](references/cache-workflows.md) |
| Capture a stream for server rendering, register codecs, hydrate, or transfer a loader selection | [Hydration and SSR](references/hydration-and-ssr.md) |
| Rebuild reactive options, mount providers, use Suspense, or choose transport and versions | [Frameworks and hosts](references/frameworks-and-hosts.md) |

## Handle failures and cleanup

- Catch configuration and key preparation failures where you build the tree or options. Incompatible hashing can also fail during stream execution.
- Read a contract-declared failure with `getDeclaredError(query.error)`. It accepts `null` and returns the single typed failure, or `undefined` for other errors, defects, interruptions, and composite Causes. Name the union with `InferDeclaredError<typeof leaf>`.
- Use `isEffectApiQueryError` for failed Effect Exits from either adapter and `getExecutionCause` to read the original Cause. Runner rejections without an Exit pass through.
- A Layer that fails to build rejects every execution with the Layer error in the Cause, and its type joins the error union. The tree releases the failed build, and the next execution builds the Layer again. After `dispose()`, executions fail with a `UtilsDisposed` configuration defect. A Layer that lacks the protocol or `HttpClient` at runtime fails with an `InvalidRpcClient` or `InvalidHttpClient` configuration defect.
- Before disposal, stop consumers, cancel queries, and wait for local stream cleanup, pending preparation, and accepted mutations. Native cancellation can settle before finalizers finish. Use an application command protocol to stop server work.

## Verify before handoff

Type-check one call against the installed package with strict settings, and exercise its result and cache behavior. If you changed identity or lifetime, confirm that entries stay separate and disposal completes cleanly.
