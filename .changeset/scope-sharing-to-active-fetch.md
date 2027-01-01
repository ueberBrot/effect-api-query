---
"@ueberbrot/effect-api-query": patch
---

Keep `setQueryData` independent of the QueryClient's fetch-time `structuralSharing` default when an application reuses an object from a cancelled request, a failed or evicted page, or a direct call to `queryFn`. A manual write while the next page loads also leaves the policy available for the completed fetch.
