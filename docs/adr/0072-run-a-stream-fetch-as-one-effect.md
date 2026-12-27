# Run a stream fetch as one Effect

Status: Accepted. Partially amends [ADR 0037](0037-own-stream-publication-through-query-core.md). Partially amends [ADR 0071](0071-wait-for-query-finalizers-on-dispose.md) for how the tree tracks a stream. Supersedes [ADR 0056](0056-rethrow-pending-pull-failures-during-stream-cleanup.md).

## Context

ADR 0037 kept a bridge from Effect to an async iterator, because Query Core's streamed-query helper needed one. The runner only opened the stream. Later pulls and the cleanup ran in fibers that the runner did not see, so three parts had to pass on interruption and finalizer Causes.

ADR 0037 also found the cache entry through an index of the whole cache. The index called the hash functions of unrelated queries, so one of them could make every new stream fail.

## Decision

The runner runs the whole fetch: source, publications, and cleanup. `publishStream` pushes values into a synchronous callback. A publication deadline needs a timer, but no second fiber that pulls.

Query Core passes the entry's own key object to the query function. A stream fetch uses the entry under the client's current hash only if that entry holds the same key object and is fetching. Otherwise it fails with `UnsupportedQueryHash`. No other query is read.

The runner's promise settles after the cleanup, so `dispose` tracks a stream like every other execution.

A cancelled attempt does not open the stream, does not reset the query, and drops later publications.

## Consequences

- After a hashing change, a new fetch succeeds under the new hash. Only a refetch of the old entry fails.
- A generated stream query function works only when Query Core calls it.
- A source that emits at once publishes its first value before `queryClient.query` returns.
- An error after cancellation contains the interruption together with the finalizer Causes.
- A custom runner must follow its `signal`, as it already must for requests.
