---
"@ueberbrot/effect-api-query": patch
---

`fetchStreamSnapshot` now only cancels the fetch it started, so a refetch that follows it runs normally. It no longer starts the query function after an abort or a timeout, and no longer causes an unhandled rejection.
