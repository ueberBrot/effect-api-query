---
"@ueberbrot/effect-api-query": patch
---

Load faster in Node. The package now imports each Effect module from its own path instead of the `effect`, `effect/http`, `effect/http-api`, and `effect/rpc` barrels. An application that also avoids those barrels loads fewer Effect files at startup. Bundle size does not change.
