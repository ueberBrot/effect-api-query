---
"@ueberbrot/effect-api-query": minor
---

**Breaking:** `recoverStream` now counts retries since the last accepted event, in both `retryDelay` and `onState`. To cap all reconnects of a feed, keep your own count.
