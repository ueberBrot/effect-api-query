---
"@ueberbrot/effect-api-query": patch
---

RPC keys now leave out object members that the payload Schema encodes as `undefined`. Before, such a payload was rejected with `InvalidKeyValue`.
