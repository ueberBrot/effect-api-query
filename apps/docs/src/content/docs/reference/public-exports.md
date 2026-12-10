---
title: Public Exports
description: Values and types of the package root, the advanced subpath, and the React subpath.
---

The package has three entry points. Most apps need only the root.

| Entry point | Contents |
| --- | --- |
| `@ueberbrot/effect-api-query` | Factories, policies, configuration, errors and error helpers, inference types, and Promise hydration helpers |
| `@ueberbrot/effect-api-query/advanced` | Helpers for owners, stream snapshots and recovery, filters, hand-written codecs, prepared input, Effect cache operations, and loader descriptors |
| `@ueberbrot/effect-api-query/react` | Optional React context helpers for query owners |

## Root

Import these values and types from `@ueberbrot/effect-api-query`.

| Export | Purpose |
| --- | --- |
| `createRpcQueryUtils` | Builds the RPC utility tree from a Layer or a ready client. |
| `createHttpApiQueryUtils` | Builds the HTTP utility tree from a Layer or a ready client. |
| `LayerOwnedUtils` | A utility tree with `dispose()` and `Symbol.asyncDispose`, returned by the Layer form. |
| `DisposeOptions` | The `timeoutMs` after which `dispose()` interrupts mutations and calls that still run. |
| `CreateRpcQueryUtilsLayerOptions`, `RpcLayerClientOptions` | Option types for the RPC Layer form. |
| `CreateHttpApiQueryUtilsLayerOptions`, `HttpApiLayerClientOptions` | Option types for the HTTP Layer form. |
| `CreateRpcQueryUtilsOptions` | Option type for the RPC factory. |
| `RpcQueryUtils` | Generated utility-tree type. |
| `RpcServiceSource` | Tells `RpcQueryUtils` who provides the services of `effect()`: `"client"` (the caller) or `"layer"` (the tree). |
| `ReadyRpcClient` | Tag-keyed or flat RPC client accepted by the ready-client form. |
| `UnaryRpcOptions`, `StreamingRpcOptions` | Request-local RPC options for unary and streaming leaves. |
| `HttpApiQueryUtils`, `CreateHttpApiQueryUtilsOptions`, `HttpApiKeyEncoder` | HTTP utility-tree type, ready-client option type, and HTTP key-encoder type. |
| `configureUtils` | Configure policies and ordered interceptors on a tree, branch, or leaf. |
| `defineRpcPolicy`, `defineHttpApiPolicy` | Check reusable policy maps against contracts before acquiring clients. |
| `UtilsConfiguration`, `ConfiguredUtils` | Type configuration and the configured utility tree. |
| `QueryPolicy`, `MutationPolicy` | Types for reusable native policies specific to a leaf. |
| `MutationPolicyOptions` | Selects callback replacement or shared-before-local composition. |
| `QueryInterceptor`, `MutationInterceptor` | Type native execution context, input, and continuation. |
| `getDeclaredError` | Returns the single typed failure of an execution error, or `undefined`. |
| `isEffectApiQueryError`, `getExecutionCause` | Recognize either execution wrapper and read its original Cause. |
| `findDeclaredError`, `matchDeclaredError` | Select or handle one tagged failure in an execution error. |
| `retryExecutionError`, `RetryExecutionErrorOptions` | Build a bounded Query retry predicate for single typed failures. Without arguments, it retries only transient failures. |
| `isRetryableFailure` | Return `true` for a transport failure, a timeout, or HTTP status 408, 429, 500, 502, 503, or 504. |
| `createContractHydrationRegistry` | Derive hydration codecs from an RPC group or HttpApi without a client. |
| `dehydrateQueries`, `hydrateQueries` | Encode and decode a snapshot with a registry whose codecs need no services. |
| `HydrationCodec`, `HydrationRegistry`, `HydrationRegistryEntry`, `HydrationCodecError`, `HydrationCodecErrorCode` | Type codec registration, snapshot preparation, and registration failures. |
| `RpcContractHydrationOptions`, `RpcContractHydrationViews`, `HttpContractHydrationOptions`, `HttpContractHydrationViews`, `HttpMetadataHydrationConfig` | Type the options of `createContractHydrationRegistry`. |
| `InferInput` | Derives operation input from a generated leaf. |
| `InferQueryData`, `InferQueryError` | Derive cached data and failures for a supported query view. |
| `InferMutationData`, `InferMutationError` | Derive a buffered mutation's result and execution error. |
| `InferDeclaredError` | Derives the typed failures inside a leaf's execution error. |
| `PreparedInput` | Type of an owner-bound prepared input. |
| `skipToken` | Query Core's exact sentinel for disabling queries that require input. |
| `EffectRpcQueryConfigError` | Invalid factory or builder configuration. |
| `EffectRpcQueryKeyError` | Payload or key preparation failure. |
| `EffectRpcQueryError` | Failed RPC `Exit` with its Effect `Cause`. |
| `EffectRpcQueryEmptyStreamError` | Live stream completed without a value. |
| `isEffectRpcQueryError` | Runtime guard for RPC execution errors. |
| `EffectHttpApiQueryConfigError`, `EffectHttpApiQueryKeyError`, `EffectHttpApiQueryError`, `EffectHttpApiQueryEmptyStreamError` | HTTP counterparts of the RPC error classes. |
| `isEffectHttpApiQueryError` | Runtime guard for HTTP execution errors. |
| `RuntimeInput`, `RunPromiseExit` | Factory runtime input and runner function type with optional abort signal. |
| `KeyEncoder` | Synchronous semantic key-encoder type. |
| `JsonValue` | Immutable strict-JSON key value. |
| `QueryData` | Query success type with possible `undefined` normalized to `null`. |
| `SkipToken` | Type of the exported skip sentinel. |
| `EffectRpcQueryConfigErrorCode` | Stable configuration error-code union. |
| `EffectRpcQueryKeyErrorCode` | Stable key error-code union. |
| `EffectHttpApiQueryConfigErrorCode`, `EffectHttpApiQueryKeyErrorCode` | Stable HTTP error-code unions. |
| `KeyPrefix`, `OptionalKeyPrefix` | Key prefix types for the factories. |

## Advanced subpath

Import these values and types from `@ueberbrot/effect-api-query/advanced`.

| Export | Purpose |
| --- | --- |
| `acquireQueryOwner`, `QueryOwner`, `QueryOwnerSetup`, `WrapRunnerOptions` | Opt in to acquired/borrowed resource setup, guarded cache callbacks and local query/mutation retirement. |
| `fetchStreamSnapshot`, `StreamSnapshotOptions` | Capture stream data and wait for exact-query cancellation and local cleanup. |
| `recoverStream` | Reconnect a decoded stream with application-supplied cursor and recovery policy. |
| `RecoverStreamOptions`, `StreamConnectionState`, `StreamCursorPolicy` | Type recovery hooks and local connection states. |
| `viewPrefix` | Selects every input of one supported leaf view. |
| `createQueryFilter` | Binds a supported view and an explicit partial-input projection to native filters. |
| `QueryFilterEncoder`, `QueryFilterOptions` | Types partial projections and native filter conditions. |
| `createHydrationRegistry`, `hydrationCallbacks` | Combine registries or codecs, and build native serialization callbacks for one view. |
| `queryViewCodec`, `infiniteQueryCodec` | Bind paired Schema codecs to a leaf view or infinite pages and page parameters. |
| `HydrationCodec`, `HydrationRegistryEntry` | Codec and registry entry types, also exported from the root. |
| `prepareInput`, `PreparedInput` | Reuse owner-bound input preparation explicitly. The type is also exported from the root. |
| `consumeEvents`, `ConsumeEventsOptions` | Consume events sequentially with start and exit callbacks. |
| `runQueryEvents` | Run sequential event handlers and recovery against a retiring query owner's native cache. |
| `queryEffects`, `QueryClientService` | Compose native cache operations in Effect with the existing application QueryClient. |
| `QueryClientOperationError` | Retains exact native rejections, including execution wrappers, as an unknown cause. |
| `schemaStructuralSharing`, `SchemaStructuralSharingOptions` | Share unchanged decoded values between fetches. |
| `createQueryDescriptor`, `QueryDescriptor`, `QueryDescriptorError` | Transfer a typed operation selection from a loader. |
| `bindReactivityInvalidation`, `ReactivityInvalidationBinding`, `ReactivityInvalidationOptions` | Connect Effect Reactivity keys to native query invalidation within a Scope. |

See the [HTTP factory](/effect-api-query/reference/http-factory/) for HTTP types and [errors](/effect-api-query/reference/errors/) for error classes and codes.

Use `UnaryRpcOptions` for local headers and Context. `StreamingRpcOptions` adds the client's stream buffer size. See [request-local RPC options](/effect-api-query/reference/generated-builders/#request-local-rpc-options).

## React subpath

Import `createQueryUtilsContext`, `QueryOwnerProvider`, and `useQueryOwner` from `@ueberbrot/effect-api-query/react`. They pass a query owner to components. An app with a module-level tree needs only `QueryClientProvider` from TanStack Query. See [per-user caches and owner swaps](/effect-api-query/guides/react-query/#per-user-caches-and-owner-swaps).

| Export | Purpose |
| --- | --- |
| `QueryOwnerProvider`, `QueryOwnerProviderProps` | Passes a caller-owned query owner to components. Set `provideQueryClient: false` when an outer host already provides the QueryClient. |
| `useQueryOwner` | Reads the nearest query owner. |
| `createQueryUtilsContext`, `QueryUtilsContext` | Creates a typed `Provider` and `useQueryUtils` pair for one utility tree or resource bundle. |
| `QueryUtilsProviderProps` | Props of that `Provider`: either an `owner`, or `utils` with an optional `client`. |

## fetchStreamSnapshot

`fetchStreamSnapshot(queryClient, options, controls?)` comes from the advanced subpath. It returns `Promise<TData>` and applies native `select`. Pass options with a callable query function, usually from `streamedOptions` or `liveOptions`. Skipped and infinite options are not accepted.

| Control | Default | Meaning |
| --- | --- | --- |
| `mode` | `'fresh'` | Starts an owned attempt. `'cached'` returns an existing successful value without acquiring work. |
| `signal` | Omitted | Rejects on request abort using `signal.reason`. An already aborted signal acquires no work. |
| `timeoutMs` | `10_000` | Limits the wait for publication or completion to a finite positive value at most `2_147_483_647`. |

Reserve an idle, unobserved exact key for fresh capture. A fresh capture starts despite a fresh cache entry. Use `cached` to select from existing successful data even if another observer is present. If there is none, the helper starts a fresh capture. Set hashing in QueryClient defaults.

| Outcome | Result |
| --- | --- |
| First new publication | Returns selected data after cancelling and finalizing the exact query. |
| Successful completion | Returns the completed selected data. |
| Empty accumulated stream | Returns the native empty history, subject to its refetch policy. |
| Empty live stream | Rejects with the adapter's empty-stream error. |
| Terminal query failure | Rejects with the original failure after native retry policy and local cleanup. |
| Timeout | Rejects with a `DOMException` named `TimeoutError` after cancellation and local cleanup. |
| Request abort | Rejects with the abort reason after cancellation and local cleanup. |
| External cancellation before publication | Rejects with Query Core's `CancelledError` after local cleanup. |

On settlement the helper removes its listeners and timer. Avoid other writes to the key during capture. The timeout bounds the wait for data. Local finalizers must still finish. Use an application acknowledgement for remote cleanup. See [stream snapshots](/effect-api-query/guides/stream-snapshots/).

## Type inference

See [type inference](/effect-api-query/reference/type-inference/) for input, cached data before `select`, mutation results, and errors.

## Select a view prefix

`viewPrefix(leaf, view)` comes from the advanced subpath. It returns a frozen key prefix for every input and stream policy of one view. Use it with filters or `setQueryDefaults`. It has no data tag, so broad reads infer `unknown`. Use a concrete generated key for typed exact access. See [cache filters](/effect-api-query/guides/cache-filters/).

## Configure shared behavior

`configureUtils(treeOrLeaf, configuration)` returns frozen utilities and keeps their keys. Set TanStack options and `interceptors` inside each view. Mutations also take `callbacks: "replace" | "compose"`. Use `paths` for named descendants.

Policy precedence runs from QueryClient defaults to tree, branch, leaf, and call site. Interceptors wrap broad to specific, with the first entry outermost. Leaf callbacks infer contract types. Shared callbacks receive `unknown`.

Use `QueryPolicy<Leaf, View>` or `MutationPolicy<Leaf>` for reusable settings. Keep input, selection, initial data, page mapping, and optimistic context local. A `streamed` retention setting applies to both keys and options.

See [defaults and policies](/effect-api-query/guides/query-defaults/) for callback composition and examples.

## QueryClient operations in Effect

See [query effects](/effect-api-query/guides/query-effects/) to read, update, or invalidate the native cache from Effect and handle interruption.

## Loader selections

Import `createQueryDescriptor` from the advanced subpath. Use it to register one leaf and view for transfer. `QueryDescriptor` describes the selection. `QueryDescriptorError` reports malformed, incompatible, input, and identity failures before execution. See [loader selections](/effect-api-query/guides/loader-descriptors/).
