---
"@ueberbrot/effect-api-query": patch
---

`fetchStreamSnapshot` now calls `select` once per captured publication, including `NaN`. If the selector throws, the snapshot rejects with that original error.
