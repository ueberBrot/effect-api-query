---
"@ueberbrot/effect-api-query": patch
---

`fetchStreamSnapshot` now only cancels the fetch it started, so a refetch that follows it runs normally instead of being cancelled or staying in `fetching`. It also aborts a run that a persister leaves behind, no longer starts the query function after an abort or a timeout, and no longer causes an unhandled rejection when its own invalidation is aborted.
