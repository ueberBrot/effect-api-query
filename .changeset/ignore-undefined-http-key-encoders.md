---
"@ueberbrot/effect-api-query": patch
---

`createHttpApiQueryUtils` now ignores a key encoder entry whose value is `undefined`, as `createRpcQueryUtils` already did. Before, an `undefined` entry for an unknown endpoint threw `UnknownKeyEncoder`.
