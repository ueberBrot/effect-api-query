---
"@ueberbrot/effect-api-query": patch
---

`retry: retryExecutionError()` now type-checks on a tree or branch, `getDeclaredError` now infers the errors of a stream leaf, and `effect()` on a Layer-owned HTTP tree no longer asks for services that the Layer provides. A `Redacted` payload value in a `ReadonlyMap` or `ReadonlySet` now needs a key encoder in the types too, because the factory already throws without one.
