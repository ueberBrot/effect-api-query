---
"@ueberbrot/effect-api-query": patch
---

`dispose()` on a Layer-owned HTTP utility tree now interrupts running SSE and NDJSON live and streamed queries, as it already did for RPC streams. Before, an HTTP stream kept its response open and the query never settled.
