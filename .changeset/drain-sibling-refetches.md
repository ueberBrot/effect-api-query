---
"@ueberbrot/effect-api-query": patch
---

When a Reactivity filter starts multiple refetches with `throwOnError: true`, `bridge.flush` now waits for the remaining refetches after the first failure. The original error still reaches `onError` immediately.
