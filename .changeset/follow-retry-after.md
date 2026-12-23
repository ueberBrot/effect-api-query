---
"@ueberbrot/effect-api-query": minor
---

Add `withRetryAfter()` for the HTTP client Layer. After a 429 or 503 response with a `Retry-After` header, the client waits as long as the server asks and sends the request again.

```ts
FetchHttpClient.layer.pipe(withRetryAfter());
```
