---
"@ueberbrot/effect-api-query": patch
---

Both factories now reject a key encoder that is not a function when they build the tree, with `TypeError("Key encoders must be functions")`. Before, the error came on the first key, or a `null` entry was dropped silently.

A client method that returns something other than an Effect or a Stream now fails the request with the usual execution error, such as `EffectRpcQueryError`. The `TypeError` that names the operation is the defect in its Cause. Before, the request failed later with an unrelated error.
