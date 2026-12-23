---
"@ueberbrot/effect-api-query": patch
---

Fix `dispose()` on a query owner, which rejected with `Query owner is retired` while a tracked query waited in an interceptor.
