---
"@ueberbrot/effect-api-query": minor
---

A project that emits declarations can export leaves and `mutationOptions()`. **Breaking:** the error of an RPC infinite query now includes `EffectRpcQueryKeyError`, because a later page can fail with it. HTTP leaves are now interfaces, like RPC leaves, so they no longer fit `Record<string, unknown>`.
