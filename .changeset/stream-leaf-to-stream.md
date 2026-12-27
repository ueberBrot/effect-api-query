---
"@ueberbrot/effect-api-query": minor
---

Streaming operations have `toStream()`, which returns the client's decoded Effect Stream for programs that do not cache it. **Breaking:** a path segment named `toStream` is now reserved, so rename an operation or group that uses it.
