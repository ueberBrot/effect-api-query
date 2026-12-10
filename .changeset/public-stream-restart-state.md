---
"@ueberbrot/effect-api-query": patch
---

Live and reset stream refetches no longer read Query Core's internal `Query.resetState`. A live refetch now restores `initialData` from the query options.
