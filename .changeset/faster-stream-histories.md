---
"@ueberbrot/effect-api-query": patch
---

`streamedOptions` no longer compares the whole history on each publication, so a stream of 10,000 values with `maxChunks: 1000` spends about 50 times less time in the cache. Elements that stay in a moving window now keep their references.
