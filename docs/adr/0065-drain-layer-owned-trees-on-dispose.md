# Drain Layer-owned trees on dispose

Status: Accepted. Amends the disposal behavior of [ADR 0060](0060-let-factories-own-a-layer-built-client.md). The rest of ADR 0060 remains accepted.

## Context

ADR 0060's `dispose` closes the runtime at once, so execution started before `dispose` can observe closed transport. Applications had to cancel queries and wait for mutations themselves before they disposed a tree. Coding agents often skipped that step or wrote fragile `try`/`finally` cleanup. A mutation that the server applied could then fail on the client.

## Decision

`dispose` on a Layer-owned tree runs these steps:

1. Reject new executions with `UtilsDisposed`.
2. Interrupt running query, infinite, metadata, live, and streamed executions that this tree started.
3. Wait for the mutation and `call` executions of this tree whose `mutationFn` or `call` already started.
4. Wait for the finalizers of the query, infinite, and metadata executions that step 2 interrupted, because they can use Layer services.
5. Close the runtime, the client, and every Layer resource.

The tree classifies an execution by the builder that started it, not by whether the caller passed an `AbortSignal`. A `call` with a signal still drains. Effects that the caller runs from `effect` are not tracked; they observe the closed runtime as before.

A dispose during the first build skips steps 3 and 4 and closes the runtime at once, as in ADR 0060. No execution has a client yet, so nothing can drain. Repeated calls share one outcome.

The wait has no default bound. `dispose({ timeoutMs })` interrupts mutations and calls that are still running after `timeoutMs` milliseconds. The name matches the other millisecond options, such as `timeoutMs` and `publicationMaxWaitMs`. Each call can pass its own `timeoutMs`, so a later call can shorten the wait that an earlier call started.

`timeoutMs: Infinity` means no deadline, the same as omitting it. `dispose` rejects with a `TypeError`, before it changes any state, when `timeoutMs` is NaN, negative, or a finite value above 2147483647. Node and browsers fire a timer whose delay is above 2147483647 or `Infinity` almost at once, so passing such a value through would interrupt after about 1 ms. Rejecting it is preferred to clamping it, because a clamped deadline of about 24.8 days silently differs from what the caller wrote.

The deadline only starts interruption. Interrupted executions still run their finalizers, and step 5 still releases every Layer resource, so `timeoutMs` does not bound the total time of `dispose`. After the deadline, `dispose` stops waiting for the finalizers of step 4, so a query finalizer that never ends cannot keep it pending. Without `timeoutMs`, it can.

## Consequences

`await rpc.dispose()` and `await using` release a tree without losing a mutation whose execution already started. Interrupted queries fail with an interrupt-only Cause; streams stop the same way.

`dispose` does not wait for the finalizers of an open live or streamed query. The runner settles when the stream opens, and an async iterator consumes the rest, so the tree does not see when it closes. A stream finalizer can therefore run after the Layer is released.

Draining covers only executions that started. TanStack Query can accept a mutation and call `mutationFn` later: behind an earlier mutation with the same `scope.id`, after a pause while offline, or after `onMutate` settles when `mutate()` ran in the same tick as `dispose`. Such a mutation reaches the tree after step 1 and fails with `UtilsDisposed`. The tree cannot see these mutations because they live in the QueryClient, which it does not own. Applications that must keep them wait until `queryClient.isMutating({ mutationKey: tree.key() })` is 0 before they call `dispose`.

A fixed default bound would interrupt legitimate slow work, such as an upload, and no value fits every transport. Without a bound, a mutation on a stalled connection can keep `dispose` pending until the transport gives up. Server shutdown and tests that need a deadline pass `timeoutMs`.
