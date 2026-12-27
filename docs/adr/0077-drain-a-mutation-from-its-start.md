# Drain a mutation from its start

Status: Accepted. Partially amends [ADR 0065](0065-drain-layer-owned-trees-on-dispose.md) for mutations that wait in an interceptor.

## Context

ADR 0065 promises that `dispose` waits for a mutation whose `mutationFn` already started. The tree tracked a mutation only when its request started. If an interceptor still waited, for example for a token, `dispose` closed the runtime and the mutation failed with `UtilsDisposed`. The write was lost although TanStack Query had started it.

## Decision

The tree holds a mutation from the start of `mutationFn`, before its interceptors run. A held mutation can still use the client after `dispose` starts. New executions are refused as before.

The hold ends when the request of the mutation settles, or when an interceptor fails before it calls `next`. An interceptor can therefore await `dispose` after `next`.

The deadline of `timeoutMs` ends all holds. A mutation that calls `next` after that fails with `UtilsDisposed`. So does a TanStack `retry` of a mutation, because each attempt is a new hold and `dispose` refuses new ones. A dispose during the first build still closes the runtime at once.

A query interceptor is not held, because `dispose` interrupts queries anyway.

## Consequences

`dispose` waits for a mutation that already started. The write is still lost when no execution has built the client yet, when an interceptor starts another operation of the same tree after `dispose`, or when it waits for a query of the same tree that `dispose` interrupts. These interceptors fail, and the mutation fails with them.

Without `timeoutMs`, a mutation interceptor that never settles keeps `dispose` pending, as a mutation that never settles does. An interceptor that awaits `dispose` before `next` waits for itself until the deadline.
