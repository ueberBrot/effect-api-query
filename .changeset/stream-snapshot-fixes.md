---
"@ueberbrot/effect-api-query": patch
---

After `fetchStreamSnapshot`, a refetch of the query runs its query function again. Before, the query stayed in `fetching` forever. An abort or a timeout no longer starts the query function, and an abort during the snapshot's own invalidation no longer causes an unhandled rejection.
