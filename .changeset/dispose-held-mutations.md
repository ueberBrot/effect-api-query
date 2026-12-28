---
"@ueberbrot/effect-api-query": patch
---

`dispose()` on a Layer-owned tree waits for a mutation that is still in an async interceptor, if the client was already built and the interceptor does not use the same tree. Before, the mutation failed with `UtilsDisposed` and the write was lost.
