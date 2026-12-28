---
"@ueberbrot/effect-api-query": minor
---

**Breaking:** `consumeEvents` is gone; use `Stream.runForEach(source, onEvent)`. `ConsumeEventsOptions` is now `QueryEventsOptions`.
