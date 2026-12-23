---
"@ueberbrot/effect-api-query": minor
---

Add `withRetryAfter`, a plugin for the HTTP client Layer. When a server answers with status 429 or 503 and a `Retry-After` header, the client waits as long as the server asks and sends the request again:

```ts
const http = createHttpApiQueryUtils(Api, {
  baseUrl,
  layer: FetchHttpClient.layer.pipe(withRetryAfter()),
});
```

It works for HTTP and for RPC over HTTP, in queries, mutations, and direct calls. `maxRetries` defaults to 3. `maxDelay` defaults to 30 seconds; if the server asks for more, its response is returned at once.
