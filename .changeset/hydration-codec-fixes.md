---
"@ueberbrot/effect-api-query": patch
---

Contract hydration now restores unions nested in `Schema.UndefinedOr`, structs with a union index signature, and classes with their own fields inside a union without loss. Recursive unions with members that differ early, such as in a tag, no longer take exponential time to dehydrate, and Effect crypto keys are rejected at setup.
