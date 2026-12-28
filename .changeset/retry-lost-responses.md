---
"@ueberbrot/effect-api-query": patch
---

`retryExecutionError()` now also retries queries and streams that lose the connection while the response arrives, and gateway pages on a status with a declared error. Set `retry: false` on a stream with `refetchMode: "append"` if the server replays its history.
