---
"@ueberbrot/effect-api-query": minor
---

**Breaking:** the snapshot format of contract hydration changed, so deploy the server and the browser together. Hydration restores the exact union member that was cached and no longer runs contract transforms or decoding middleware.
