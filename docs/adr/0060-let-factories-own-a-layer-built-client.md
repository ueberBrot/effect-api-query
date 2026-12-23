# Let factories own a Layer-built client

Status: Accepted. Partially amends [ADR 0007](0007-keep-the-core-factory-lifecycle-neutral.md) and [ADR 0044](0044-simplify-factory-setup-and-owner-tracking.md). Extends [ADR 0050](0050-direct-leaf-execution-and-shared-error-handling.md). Disposal amended by [ADR 0065](0065-drain-layer-owned-trees-on-dispose.md). Extended by [ADR 0070](0070-follow-retry-after-in-the-client-layer.md).

## Context

A first query needed a Scope, a protocol Layer, `runPromise` for the client, and cleanup code. Client acquisition is asynchronous, so applications could not create a utility tree at module level. Every framework guide repeated this setup.

## Decision

Both factories accept `layer` instead of `client` and `runtime`. The RPC Layer provides `RpcClient.Protocol`, client middleware, and payload Schema services. The HTTP Layer provides `HttpClient.HttpClient`, client middleware, and Schema services; `baseUrl`, `transformClient`, and `transformResponse` configure the client.

Construction stays synchronous. The factory wraps the Layer in a `ManagedRuntime` and builds the client on the first execution. Each tree builds one client. Every generated operation, including `call` and `effect`, receives the Layer context, so returned Effects need no services.

The root of a Layer-owned tree has `dispose`. It disposes the runtime, which closes the client and every Layer resource. Repeated calls share one outcome. Configured copies keep the same `dispose`. A top-level contract path named `dispose` is a path collision in this form only.

Layer failures stay in the execution error's Cause, and the error type includes the Layer error. A failed build releases its runtime, and the next execution builds the Layer again. Concurrent first executions share one build. After `dispose`, executions fail with `UtilsDisposed`. Passing `layer` with `client` or `runtime` is a type error and throws `TypeError`. A Layer that lacks the protocol or `HttpClient` fails execution with `InvalidRpcClient` or `InvalidHttpClient`.

The ready-client form is unchanged.

## Consequences

Applications create trees at module level and pass generated options to any TanStack adapter without a provider. A per-user cache still needs a tree per user or a `keyPrefix`; query owners remain opt-in.

The factories now own a lifetime when the caller asks for it. Execution started before `dispose` can observe closed transport. Callers cancel queries before disposal, as with ready clients.

The erased overload implementation cannot prove that a Layer provides the services its client needs. The RPC factory reads the protocol from the built context. The HTTP factory passes the built context through `provideLayerContext` in `src/core/client-source.ts`. That helper holds one unchecked assertion with a lint exception, because middleware typed through `HttpApi.Top` hides the services it needs. The public overloads require the Layer to provide them.
