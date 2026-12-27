---
"@ueberbrot/effect-api-query": minor
---

**Breaking:** an HTTP request part with a name in `HttpApi.RedactedNames` now also needs a key encoder if it is or contains an empty struct or a recursive Schema, even if you send no secret. Conflicting header names fail with `RequestEncodingFailed`, and a class instance in a header can have `undefined` members.
