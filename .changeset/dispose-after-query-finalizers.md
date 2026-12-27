---
"@ueberbrot/effect-api-query": patch
---

`dispose` now waits for the finalizers of interrupted queries before it releases the Layer, up to `timeoutMs` if you set it. A call with an already aborted signal no longer starts the request.
