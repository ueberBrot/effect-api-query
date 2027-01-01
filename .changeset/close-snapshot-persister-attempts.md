---
"@ueberbrot/effect-api-query": patch
---

A stream snapshot now rejects calls to a persister's saved query function once that persister attempt has finished. A delayed call can no longer overwrite restored data or turn a failed snapshot into a successful cache entry.
