---
"@ueberbrot/effect-api-query": patch
---

All callers of `dispose()` on a Layer-owned utility tree now receive the same release error, even when a query's interruption handler calls `dispose()` again before the first call returns.
