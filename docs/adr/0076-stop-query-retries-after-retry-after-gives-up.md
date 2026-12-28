# Stop query retries after Retry-After gives up

Status: Accepted. Partially amends [ADR 0070](0070-follow-retry-after-in-the-client-layer.md) for query retries.

## Context

`withRetryAfter` retries inside one TanStack Query attempt. When it gives up, `retryExecutionError` retried the same response from outside. With the defaults of both, a query sent 16 requests. If the server asked for more than `maxDelay`, the query sent three more requests too early. ADR 0070 left it to applications to exclude such responses, and the guide needed 20 lines for that.

## Decision

`withRetryAfter` remembers each request that it gives up on in a `WeakSet`. `retryExecutionError` does not retry a failure with a response and a remembered request, even if a custom `shouldRetry` accepts it. It remembers the request and not the response, because Effect's client wraps the response, while each attempt of TanStack Query builds its own request. Middleware can send the same request again, so a failure without a response, such as a lost connection, is still retried.

`isRetryableFailure` still accepts the failure, so an application can offer a retry button.

## Consequences

If every response has a valid `Retry-After` header, a query sends at most four requests with the defaults of both, and one if the server asks for more than `maxDelay`. A response without the header still gets the retries of TanStack Query. An error that the contract declares for the status carries no request, so a `shouldRetry` that accepts it still multiplies the requests. The same happens behind middleware that puts another request on the response.
