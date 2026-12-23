---
"@ueberbrot/effect-api-query": patch
---

Build a Layer again after every failed build. Until now, a tree kept the old failure for one more call when all callers had aborted before the build failed. When a build interrupted itself, every later call failed.
