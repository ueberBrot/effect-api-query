---
"@ueberbrot/effect-api-query": minor
---

Keep cached `Date`, `Schema.Class`, `Option`, and other decoded values when a refetch returns equal data. Components that select an unchanged value no longer render again.

An equal refetch no longer creates new object references. If your code relies on them, or a `Schema.Class` has private state, see [Share Decoded Values](https://ueberbrot.github.io/effect-api-query/guides/share-decoded-values/). Set `structuralSharing: false` to turn it off.
