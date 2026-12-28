# Wait for query finalizers on dispose

Status: Accepted. Partially amends [ADR 0065](0065-drain-layer-owned-trees-on-dispose.md) for interrupted executions and for mutations that wait in an interceptor. Partially amended by [ADR 0072](0072-run-a-stream-fetch-as-one-effect.md) for how the tree tracks a stream.

## Context

ADR 0065's `dispose` interrupts queries and streams and then closes the runtime. It does not wait for their finalizers. A finalizer can therefore run after the Layer service that it uses is released.

The tree also tracked a mutation only from its request. If an interceptor still waited, for example for a token, `dispose` closed the runtime and the write was lost, although `mutationFn` had started.

## Decision

Before `dispose` closes the runtime, it also waits for the finalizers of every query, infinite, metadata, live, and streamed execution that it interrupted. For a stream, it waits until the query function settles, because an async iterator consumes the stream outside the runner.

This wait takes at most 5 seconds. `dispose` then closes the runtime although a finalizer still runs. An explicit `timeoutMs` replaces the 5 seconds, so here `Infinity` differs from no `timeoutMs`. As in ADR 0065, each call brings its own limits and the shortest one wins. After `timeoutMs`, the finalizers of the interrupted mutations and calls also have 5 seconds. A dispose during the first build still closes the runtime at once.

Mutations and calls keep having no limit without `timeoutMs`, because the app needs their result. Nobody waits for the work that a finalizer cleans up. The release of the Layer has no limit, because Effect runs the release of the app's own resources to the end.

The tree holds a mutation from the start of `mutationFn`, before its interceptors run. A held mutation can still use the client after `dispose` starts. The hold ends when its request settles, when an interceptor fails before `next`, or at `timeoutMs`. A TanStack `retry` is a new hold, which `dispose` refuses. A query interceptor is not held, but a mutation interceptor that never settles keeps `dispose` pending until `timeoutMs`. An interceptor that awaits `dispose` before `next` waits for itself until `timeoutMs`. A mutation is still lost when nothing has built the client yet, or when its interceptor needs another operation of the same tree.

## Consequences

A finalizer can use Layer services, unless the limit passes first.

Effect's RPC client waits up to one second to send an interrupt, so `dispose` takes that long when a query waits for a socket that is not connected.
