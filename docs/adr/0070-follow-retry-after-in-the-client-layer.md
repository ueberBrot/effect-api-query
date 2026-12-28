# Follow Retry-After in the client Layer

Status: Accepted. Extends [ADR 0060](0060-let-factories-own-a-layer-built-client.md). Later amended for query retries: `withRetryAfter` remembers each request that it gives up on, and `retryExecutionError` does not retry a failure with a response to it. It remembers the request, because Effect's client wraps the response. An error that the contract declares carries no request, so a `shouldRetry` that accepts it still multiplies the requests.

## Context

`retryExecutionError` lets TanStack Query retry status 429 and 503, but with its own delay. A server that names a delay with `Retry-After` gets the next request too early. Effect's `HttpClient.retryTransient` reads the header, but it also retries responses without one and statuses that can follow a partly processed write.

oRPC solves this with a client plugin. In this package the client is a Layer, so a function from Layer to Layer takes that role.

## Decision

`withRetryAfter({ maxRetries, maxDelay })` returns a function that replaces the `HttpClient` service of a Layer. It builds on `retryTransient` and sends a request again only if all of these are true:

- The status is 429 or 503. Servers send both when they refuse a request, so mutations are sent again too. HTTP does not guarantee this: a gateway can send 503 after it forwarded a write. The guide asks for idempotent writes where a repeat does harm.
- The response has a valid `Retry-After` header.
- The delay is not longer than `maxDelay`. A shorter wait than the server asks for would be useless, so a longer one returns the response at once.
- The request body is not a stream, because a stream can be read only once.

It lives in `src/http` and works for RPC too, because RPC over HTTP uses the same service. It imports nothing from the HTTP adapter, so an RPC application does not load that adapter. There is no plugin registry. Applications compose other client behavior the same way.

## Consequences

The waits happen inside one TanStack Query attempt. They do not count toward `retry`, and cancellation interrupts them. Applications that also use `retryExecutionError` can retry the same failure again after the plugin gives up; the guide shows how to exclude it. RPC over WebSocket has no such header and is not covered.
