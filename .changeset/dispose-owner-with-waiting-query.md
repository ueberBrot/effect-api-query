---
"@ueberbrot/effect-api-query": patch
---

Fix `dispose()` on a query owner when a tracked query is still waiting in an interceptor. The query is cancelled, but `dispose()` rejected with `Query owner is retired`. It now resolves. It also resolves when the interceptor stops waiting because `context.signal` aborts.
