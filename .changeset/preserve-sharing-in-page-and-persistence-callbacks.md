---
"@ueberbrot/effect-api-query": patch
---

Keep the QueryClient sharing policy for the completed fetch when a `persister` or `getNextPageParam` callback writes the same object to the cache. Pass the callbacks to the query builder or configure the persister with `configureUtils` so the builder can protect these writes.
