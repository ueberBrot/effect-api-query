---
"@ueberbrot/effect-api-query": patch
---

After a failed client build, `dispose()` now waits for every Layer still closing before it reports the first release failure. This keeps resources from outliving a rejected disposal during a rebuild.
