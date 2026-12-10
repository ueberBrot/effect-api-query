---
"@ueberbrot/effect-api-query": patch
---

`QueryOwner.dispose()` reports a failure once when `owner.runMutation` wraps a tracked `mutationFn` that rejects with the same error.
