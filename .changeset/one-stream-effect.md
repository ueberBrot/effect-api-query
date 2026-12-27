---
"@ueberbrot/effect-api-query": minor
---

**Breaking:** your custom runner now runs a whole stream fetch, so it must forward `signal` to stop the stream after an unmount. A stream refetch fails with `UnsupportedQueryHash` after the key hashing changed, and so does a stream `queryFn` that you call outside `QueryClient`.
