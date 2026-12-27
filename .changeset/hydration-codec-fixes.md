---
"@ueberbrot/effect-api-query": patch
---

Contract hydration now restores more values without loss: unions nested in `Schema.UndefinedOr`, structs with a union index signature, and class instances with their own fields inside a union. Recursive unions no longer take exponential time to dehydrate.

`createContractHydrationRegistry` also accepts schemas whose intermediate steps are not JSON, and rejects Effect crypto keys at setup.
