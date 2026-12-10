---
"@ueberbrot/effect-api-query": patch
---

Keep accepting explicitly JSON-encoded `Schema.Unknown`, `Schema.ObjectKeyword`, and opaque `Schema.declare` fields in `createContractHydrationRegistry` on Effect 4.2, such as `Schema.Json.pipe(Schema.decodeTo(Schema.Unknown))`. Fields that rely on Effect's implicit JSON fallback still throw `HydrationCodecError` with code `UnencodableSchema`.
