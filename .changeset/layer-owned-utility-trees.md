---
"@ueberbrot/effect-api-query": minor
---

Create RPC and HTTP utility trees from a Layer. Pass `layer` to `createRpcQueryUtils` or `createHttpApiQueryUtils` instead of `client` and `runtime`. The tree builds its client on the first request and keeps it until you call `dispose()`. Because construction is synchronous, you can create the tree at module level and use it with any TanStack Query adapter. The ready-client form still works.

The Layer also provides the services that the RPC Schemas need, so `rpc.x.effect()` returns an Effect with no service requirements. The result type is `LayerOwnedUtils`.
