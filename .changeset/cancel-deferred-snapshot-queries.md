---
"@ueberbrot/effect-api-query": patch
---

Cancelling a stream snapshot now stops a persister from starting a delayed query with its own signal. The snapshot can finish cleanup without waiting for a query that started after cancellation.
