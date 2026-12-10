---
"@ueberbrot/effect-api-query": minor
---

Layer-owned utility trees and their configured copies implement `Symbol.asyncDispose`, so `await using rpc = createRpcQueryUtils(contract, { layer })` calls `dispose()` when the scope exits.
