---
"@ueberbrot/effect-api-query": patch
---

A `streamedOptions` query sets `failureCount` back to zero when a retry delivers its first batch. Before, the count stayed until the stream ended, and `refetchMode: "reset"` cleared it before the retry delivered anything.
