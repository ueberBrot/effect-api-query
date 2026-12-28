---
"@ueberbrot/effect-api-query": minor
---

**Breaking:** `defineRpcPolicy` and `defineHttpApiPolicy` are gone. Pass the policy map to `configureUtils`, or check it with `satisfies UtilsConfiguration<typeof rpc>`.
