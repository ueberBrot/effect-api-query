---
"@ueberbrot/effect-api-query": minor
---

**Breaking:** a live query keeps its last value during a retry, refetch, or remount until the stream emits again. Show a reconnect with `failureCount > 0`, or call `queryClient.resetQueries` to clear the value first.
