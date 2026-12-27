---
"@ueberbrot/effect-api-query": patch
---

Fix several types:

- `configureUtils` and the policy helpers accept `retry: retryExecutionError()` on a tree or branch.
- `InferDeclaredError` returns the declared errors of a streaming leaf.
- `effect()` on a Layer-owned HTTP tree no longer asks for services that the Layer provides.
- A payload field of type `Schema.Any` no longer requires a key encoder, and a `Redacted` value in a `ReadonlyMap` or `ReadonlySet` now does. The factory already threw for it.
