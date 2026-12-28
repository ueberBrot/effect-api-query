---
"@ueberbrot/effect-api-query": patch
---

If you copy a fetched value into another `QueryClient` with `setQueryData`, the `structuralSharing` function of the first client no longer runs.
