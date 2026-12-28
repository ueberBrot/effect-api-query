---
"@ueberbrot/effect-api-query": patch
---

`retryExecutionError()` now also retries queries and streams whose connection is lost while the response arrives, and gateway pages on a status such as 500 for which the endpoint declares an error. For such a page, `getDeclaredError`, `findDeclaredError`, and `matchDeclaredError` return its `HttpClientError`. Retries of mutations and direct calls do not change. Set `retry: false` on a stream with `refetchMode: "append"` if the server replays its history.
