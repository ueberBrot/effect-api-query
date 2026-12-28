---
"@ueberbrot/effect-api-query": minor
---

**Breaking:** your custom runner now runs a whole stream fetch, so it must forward `signal`, and a timeout, retry, span, or concurrency limit in it covers the whole stream. A running or refetched stream fails with `UnsupportedQueryHash` after the key hashing changed. Calling a stream `queryFn` yourself is not supported. A stream that emits at once is no longer pending when you dehydrate in the same tick, so wait for it with `fetchStreamSnapshot`.
