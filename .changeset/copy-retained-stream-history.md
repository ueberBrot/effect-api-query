---
"@ueberbrot/effect-api-query": patch
---

Accumulated streams now copy only the values retained by `maxChunks` when publishing a batch. This avoids copying discarded history when an application seeds a large cache entry or a batch exceeds the limit.
