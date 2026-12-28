---
"@ueberbrot/effect-api-query": minor
---

Path parameters listed in `HttpApi.RedactedNames` no longer enter query keys and dehydrated state in plain text. For an endpoint with such a parameter, the factory now throws `MissingKeyEncoder` until you add its encoder to `keyEncoders`, even if you only use its mutation. It already does this for redacted headers and query parameters.
