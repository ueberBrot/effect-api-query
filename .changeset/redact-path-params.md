---
"@ueberbrot/effect-api-query": minor
---

**Breaking:** path parameters listed in `HttpApi.RedactedNames` no longer enter query keys and dehydrated state in plain text. For an endpoint with such a parameter, the factory throws `MissingKeyEncoder` until you add an encoder, even if you only use its mutation: `keyEncoders: { orders: { read: ({ params }) => hash(params.token) } }`.
