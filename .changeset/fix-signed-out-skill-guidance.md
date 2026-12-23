---
"@ueberbrot/effect-api-query": patch
---

Correct the signed-out example in the agent skill that ships with the package. The skill told agents to pass `skipToken` to `me.get`, but an operation without input rejects `skipToken`. It now recommends `enabled: false`.
