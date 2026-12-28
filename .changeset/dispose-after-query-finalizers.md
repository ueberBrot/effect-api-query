---
"@ueberbrot/effect-api-query": patch
---

`dispose` now waits up to 5 seconds, or your `timeoutMs`, for the finalizers of interrupted queries and streams before it releases the Layer. A call with an already aborted signal no longer starts the request.
