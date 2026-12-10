---
"@ueberbrot/effect-api-query": minor
---

Add `isRetryableFailure`, which accepts RPC and HTTP transport failures, timeouts, and HTTP 408, 429, and 5xx responses, and rejects declared errors and defects. `retryExecutionError()` now uses it when you omit `shouldRetry`, so `retry: retryExecutionError()` retries only transient failures, up to three times.
