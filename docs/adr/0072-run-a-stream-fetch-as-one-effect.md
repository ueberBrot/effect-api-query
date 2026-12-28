# Run a stream fetch as one Effect

Status: Accepted. Partially amends [ADR 0037](0037-own-stream-publication-through-query-core.md). Partially amends [ADR 0071](0071-wait-for-query-finalizers-on-dispose.md) for how the tree tracks a stream. Supersedes [ADR 0056](0056-rethrow-pending-pull-failures-during-stream-cleanup.md).

## Context

ADR 0037 kept a bridge from Effect to an async iterator, because Query Core's streamed-query helper needed one. The runner only opened the stream. Later pulls and the cleanup ran in fibers that the runner did not see, so three parts had to pass on interruption and finalizer Causes.

ADR 0037 also found the cache entry through an index of the whole cache. The index called the hash functions of unrelated queries, so one of them could make every new stream fail.

## Decision

The runner runs the whole fetch: source, publications, and cleanup. `publishStream` pushes values into a synchronous callback. A publication deadline needs a timer, but no second fiber that pulls.

Query Core passes the entry's own key object to the query function. A stream fetch uses the entry under the client's current hash only if that entry holds the same key object and is running. If no such entry exists, or a second running entry holds the same key object, it fails with `UnsupportedQueryHash`. It compares keys by reference and calls no other hash function. Every publication goes to that entry through `setQueryData`. If the hashing changes during the stream, the next publication fails with the same error, because the client would write to another entry.

The runner's promise settles after the cleanup, so `dispose` tracks a stream like every other execution.

A cancelled attempt does not open the stream, does not reset the query, and drops later publications.

## Consequences

- After a hashing change, a new fetch succeeds under the new hash, and a refetch of the old entry fails. If the old entry still runs with the same key object, the new fetch fails too. This can happen for a live stream without input, because its options reuse one key object.
- A generated stream query function is meant for Query Core only. A direct call fails, unless a running entry holds the same key object. Then the call publishes into that entry, as before.
- A source that emits at once publishes its first value before `queryClient.query` returns.
- After `dispose` interrupts a stream, a batch that arrived earlier can still be published while a slow finalizer runs. With `timeoutMs`, that can happen after `dispose` settles.
- A policy in the runner, such as a timeout or a semaphore, covers the whole stream.
- An error after cancellation contains the interruption together with the finalizer Causes.
- A custom runner must follow its `signal`, as it already must for requests.
