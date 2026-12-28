---
"@ueberbrot/effect-api-query": patch
---

An interceptor that waits before it calls `next` no longer keeps a cancelled query running, and a cancelled streamed run no longer clears data. A foreign query with a constant or throwing key hash no longer breaks stream publication.
