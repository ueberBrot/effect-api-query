---
"@ueberbrot/effect-api-query": patch
---

`configureUtils` now merges a `paths` entry with a later policy for the same leaf, and `queryFilter` throws when its `input` cannot narrow the filter. Before, such a filter silently matched every input. Setup now also accepts an `undefined` policy path or encoder group and a tree without operations in `trackUtils`.
