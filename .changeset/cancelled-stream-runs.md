---
"@ueberbrot/effect-api-query": patch
---

An interceptor that waits before it calls `next` no longer keeps a cancelled query running, so a value that it returns after the last observer unmounts is dropped. A cancelled streamed run no longer clears data, and a foreign query in the cache with a constant or throwing key hash no longer breaks stream publication.
