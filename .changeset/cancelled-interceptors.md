---
"@ueberbrot/effect-api-query": patch
---

If a query is cancelled while an interceptor waits, `next` now rejects with the abort reason of the query and runs no further interceptor. Before, it rejected with an execution error or, for a stream, resolved.
