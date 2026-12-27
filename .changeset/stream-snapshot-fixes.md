---
"@ueberbrot/effect-api-query": patch
---

`fetchStreamSnapshot` now only cancels the fetch it started, so a refetch that follows it runs normally instead of being cancelled or staying in `fetching`. An abort or a timeout no longer starts the query function, and an abort during the snapshot's own invalidation no longer causes an unhandled rejection.
