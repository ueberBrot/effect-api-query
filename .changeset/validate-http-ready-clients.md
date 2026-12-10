---
"@ueberbrot/effect-api-query": minor
---

`createHttpApiQueryUtils` now checks a ready client when it builds the tree, as `createRpcQueryUtils` does. A client that is not an object, or that lacks a function for a generated endpoint, throws `EffectHttpApiQueryConfigError` with code `InvalidHttpClient` and the endpoint identity. Before, the tree was built and every execution of the endpoint rejected with an `EffectHttpApiQueryError` whose Cause held a `TypeError` defect. Clients from `HttpApiClient.make` are unaffected. Contract path errors such as `EndpointPathCollision` are still reported first.
