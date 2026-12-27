---
"@ueberbrot/effect-api-query": minor
---

**Breaking:** an HTTP request part with a name in `HttpApi.RedactedNames` needs a key encoder if it is an open record, an empty struct, or a recursive Schema. Conflicting header names now fail with `RequestEncodingFailed`.
