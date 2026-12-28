---
"@ueberbrot/effect-api-query": patch
---

`retry: retryExecutionError()` now type-checks on a tree or branch, `getDeclaredError` infers the errors of a stream leaf, and `effect()` on a Layer-owned HTTP tree no longer asks for services that the Layer provides. TypeScript also asks for the key encoder that the factory already needs for a `Redacted` value in a `ReadonlyMap` or `ReadonlySet`.
