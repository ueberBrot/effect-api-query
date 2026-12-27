---
"@ueberbrot/effect-api-query": patch
---

`dispose` now waits for the finalizers of interrupted queries before it releases the Layer, up to `timeoutMs` if you set it. It does not yet wait for the finalizers of open streams. A call with an already aborted signal no longer starts the request.
