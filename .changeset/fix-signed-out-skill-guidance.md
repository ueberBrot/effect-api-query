---
"@ueberbrot/effect-api-query": patch
---

Correct the signed-out example in the shipped agent skill. It now uses `enabled: false`, because an operation without input rejects `skipToken`.
