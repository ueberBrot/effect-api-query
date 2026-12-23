---
"@ueberbrot/effect-api-query": minor
---

Add `withRetryAfter()` for the HTTP client Layer. After a 429 or 503 response with a `Retry-After` header, the client waits as long as the server asks and sends the request again. By default, it retries three times and waits at most 30 seconds each time.

```ts
FetchHttpClient.layer.pipe(withRetryAfter());
```
