---
"@ueberbrot/effect-api-query": minor
---

`retryExecutionError()` no longer retries a request after `withRetryAfter()` gave up on it. If the server keeps answering with `Retry-After`, a query now sends four requests instead of 16.
