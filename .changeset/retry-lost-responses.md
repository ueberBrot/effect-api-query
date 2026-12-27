---
"@ueberbrot/effect-api-query": patch
---

`retryExecutionError()` now also retries queries and streams whose connection is lost while the response arrives, and gateway pages on a status such as 500 for which the endpoint declares an error. For such a page, `getDeclaredError`, `findDeclaredError`, `matchDeclaredError`, and `shouldRetry` receive its `HttpClientError`. A mutation with this policy also repeats when its response is lost, so its write must be idempotent. Set `retry: false` on a stream with `refetchMode: "append"` if the server replays its history.
