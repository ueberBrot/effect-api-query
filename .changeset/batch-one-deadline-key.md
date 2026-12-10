---
"@ueberbrot/effect-api-query": minor
---

Streamed keys no longer include `publicationMaxWaitMs` when the effective `publicationBatchSize` is one. A batch size of one publishes every event immediately, so the deadline has no effect, and options that differ only by it now share one cache entry. Leaf filters and configured defaults follow the same key.

Discard persisted TanStack caches and serialized SSR state that contain streamed keys with a deadline and a batch size of one, or upgrade their storage version or buster. Deploy matching versions on both sides of SSR.
