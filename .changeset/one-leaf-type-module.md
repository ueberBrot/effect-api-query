---
"@ueberbrot/effect-api-query": minor
---

A project that emits declarations can export leaves and `mutationOptions()`. **Breaking:** an RPC infinite query can now fail with `EffectRpcQueryKeyError`, so handle it, and an HTTP leaf no longer fits `Record<string, unknown>`, so pass `{ ...leaf }` there.
