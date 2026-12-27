---
"@ueberbrot/effect-api-query": patch
---

An interceptor that waits before it calls `execute` no longer keeps a cancelled query running, and a cancelled streamed run no longer clears data. A foreign query in the cache with a constant or throwing key hash no longer breaks stream publication.
