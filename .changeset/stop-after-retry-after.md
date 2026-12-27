---
"@ueberbrot/effect-api-query": minor
---

`retryExecutionError()` no longer retries a request after `withRetryAfter()` gave up on it, unless your own `shouldRetry` accepts an error that the contract declares. If the server keeps answering with `Retry-After`, a query now sends four requests instead of 16, and one if the server asks for more than `maxDelay`.
