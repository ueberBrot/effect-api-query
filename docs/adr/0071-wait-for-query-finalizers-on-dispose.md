# Wait for query finalizers on dispose

Status: Accepted. Partially amends [ADR 0065](0065-drain-layer-owned-trees-on-dispose.md) for interrupted executions. Partially amended by [ADR 0072](0072-run-a-stream-fetch-as-one-effect.md) for how the tree tracks a stream.

## Context

ADR 0065's `dispose` interrupts queries and streams and then closes the runtime. It does not wait for their finalizers. A finalizer can therefore run after the Layer service that it uses is released.

## Decision

Before `dispose` closes the runtime, it also waits for the finalizers of every query, infinite, metadata, live, and streamed execution that it interrupted. For a stream, it waits until the query function settles, because an async iterator consumes the stream outside the runner.

The deadline of `timeoutMs` ends this wait. `dispose` then closes the runtime although a finalizer still runs. A dispose during the first build still closes the runtime at once.

An interceptor that never settles does not delay `dispose`, because the tree tracks the executions inside it.

## Consequences

A finalizer can use Layer services, unless the deadline passes first.

Without `timeoutMs`, a finalizer that never ends keeps `dispose` pending. Effect's RPC client also waits up to one second to send an interrupt, so `dispose` takes that long when a query waits for a socket that is not connected. A default bound has the problem that ADR 0065 describes: no value fits every transport.
