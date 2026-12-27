---
"@ueberbrot/effect-api-query": patch
---

`retryExecutionError()` now also retries when the connection is lost while the response arrives, and when a gateway page answers with a status such as 500 for which the endpoint declares an error. For such a page, `getDeclaredError` returns the `HttpClientError` instead of `undefined`.
