---
"@ueberbrot/effect-api-query": minor
---

**Breaking:** `recoverStream` now counts retries since the last accepted event, so keep your own count to cap all reconnects of a feed. It also ends at once on a configuration error, such as `UtilsDisposed`.
