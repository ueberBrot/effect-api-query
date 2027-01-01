---
"@ueberbrot/effect-api-query": patch
---

Give each HTTP `EndpointPathCollision` error its own copy of the conflicting path. Editing that array in JavaScript can no longer change another error or cause a later call to `createHttpApiQueryUtils` to accept the same invalid contract.
