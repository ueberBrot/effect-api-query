---
"@ueberbrot/effect-api-query": patch
---

Path parameters listed in `HttpApi.RedactedNames` no longer enter query keys and dehydrated state in plain text. For a query on such an endpoint, the factory now throws `MissingKeyEncoder` until you add its encoder to `keyEncoders`, as it already does for redacted headers and query parameters.
