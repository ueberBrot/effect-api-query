---
"@ueberbrot/effect-api-query": patch
---

Contract hydration now restores unions nested in `Schema.UndefinedOr`, structs with a union index signature, and classes with their own fields inside a union without loss. Recursive unions no longer take exponential time to dehydrate if their members differ early, such as in a tag.
