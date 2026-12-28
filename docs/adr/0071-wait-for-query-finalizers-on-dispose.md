# Wait for query finalizers on dispose

Status: Accepted. Partially amends [ADR 0065](0065-drain-layer-owned-trees-on-dispose.md) for interrupted executions. Partially amended by [ADR 0072](0072-run-a-stream-fetch-as-one-effect.md) for how the tree tracks a stream.

## Context

ADR 0065's `dispose` interrupts queries and streams and then closes the runtime. It does not wait for their finalizers. A finalizer can therefore run after the Layer service that it uses is released.

## Decision

Before `dispose` closes the runtime, it also waits for the finalizers of every query, infinite, metadata, live, and streamed execution that it interrupted. For a stream, it waits until the query function settles, because an async iterator consumes the stream outside the runner.

This wait takes at most 5 seconds. `dispose` then closes the runtime although a finalizer still runs. An explicit `timeoutMs` replaces the 5 seconds, so here `Infinity` differs from no `timeoutMs`. As in ADR 0065, each call brings its own limits and the shortest one wins. After `timeoutMs`, the finalizers of the interrupted mutations and calls also have 5 seconds. A dispose during the first build still closes the runtime at once.

Mutations and calls keep having no limit without `timeoutMs`, because the app needs their result. Nobody waits for the work that a finalizer cleans up. The release of the Layer has no limit, because Effect runs the release of the app's own resources to the end.

An interceptor that never settles does not delay `dispose`, because the tree tracks the executions inside it.

## Consequences

A finalizer can use Layer services, unless the limit passes first.

Effect's RPC client waits up to one second to send an interrupt, so `dispose` takes that long when a query waits for a socket that is not connected.
