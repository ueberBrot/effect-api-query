# Return the client Stream from streaming leaves

Status: Accepted. Extends [ADR 0050](0050-direct-leaf-execution-and-shared-error-handling.md).

## Context

A program can read a stream without the Query cache, for example to invalidate queries from domain events. It had to keep the raw client next to the tree and call it with a second set of names. A Layer-owned tree does not expose its client, so such a program had to build a second one.

## Decision

Expose `toStream` on streaming RPC, SSE, and NDJSON leaves. It takes the input, or the leaf's own prepared input, and the transport options. It returns the client's decoded Effect Stream with its original errors, and it adds no cache key or view policy. In a Layer-owned tree the Layer provides the services.

The caller runs and interrupts the stream, as with `effect`. `dispose()` neither waits for it nor stops it. An RPC stream ends when its client closes, but an HTTP response that is already open can keep delivering. `recoverStream` does not retry a configuration error, so it ends when the tree is disposed.

Reserve `toStream` as a utility path segment.

## Consequences

`recoverStream` connects through the same leaf that builds the queries. An operation or group named `toStream` must be renamed.
