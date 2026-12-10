---
"@ueberbrot/effect-api-query": minor
---

Add `isRetryableFailure`, which accepts RPC and HTTP transport failures, timeouts such as a `Cause.TimeoutError` from `Effect.timeout`, and HTTP 408, 429, 500, 502, 503, and 504 responses, like Effect's `HttpClient.isTransientError` and `HttpClient.isTransientResponse`. It rejects declared errors, defects, and other statuses, such as 501. RPC over HTTP reports a gateway error page as an `RpcClientDefect`; add `HttpClient.filterStatusOk` to the protocol's HTTP client to retry it. `retryExecutionError()` now uses it when you omit `shouldRetry`, so `retry: retryExecutionError()` retries only transient failures, up to three times.
