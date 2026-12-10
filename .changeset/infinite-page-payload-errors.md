---
"@ueberbrot/effect-api-query": patch
---

When an RPC payload constructor rejects the input for a later infinite query page, the page fetch now fails with `EffectRpcQueryKeyError` and the code `PayloadConstructionFailed`, which names the RPC. Before, it failed with the raw Schema error. The first page already failed this way.
