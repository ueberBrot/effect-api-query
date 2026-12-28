---
"@ueberbrot/effect-api-query": minor
---

**Breaking:** `consumeEvents` is gone; use `Stream.runForEach(source, onEvent)`, with `Stream.onStart` and `Effect.onExit` for the old hooks. `ConsumeEventsOptions` is now `QueryEventsOptions`.
