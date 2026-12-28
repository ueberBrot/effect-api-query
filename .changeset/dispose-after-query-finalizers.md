---
"@ueberbrot/effect-api-query": patch
---

`dispose` now waits for the finalizers of interrupted queries and streams before it releases the Layer, for at most 5 seconds. Set `timeoutMs` to change that limit. A call with an already aborted signal no longer starts the request.
