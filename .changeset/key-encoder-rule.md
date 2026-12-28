---
"@ueberbrot/effect-api-query": patch
---

TypeScript now asks for a key encoder for a `Redacted` value in a `HashMap`, `HashSet`, or `Chunk`, which the factory already rejects without one. HTTP endpoints with `payload: Schema.Any` no longer disappear from the tree type.
