---
"@ueberbrot/effect-api-query": minor
---

Keep references to decoded values that did not change. When a refetch returns equal data, generated query, infinite, and metadata queries now keep the cached `Date`, `URL`, `Uint8Array`, `Map`, `Set`, `Option`, and `Schema.Class` values, like TanStack Query does for plain JSON. Components that select an unchanged value do not render again. Live queries compare each value with the one before it.

Generated options now contain a `structuralSharing` function. To turn sharing off, set `structuralSharing: false` on a call, through `configureUtils`, or in the QueryClient defaults. The QueryClient default covers fetched data, but not `select` results or `setQueryData`. `schemaStructuralSharing` still works and is only needed for your own comparison. If you added private state to a `Schema.Class`, use it for that class, because the default comparison cannot see private fields.

If your code uses a new object reference as the sign of a refetch, for example to track optimistic values, read `dataUpdatedAt` from the query state instead, or turn sharing off for that query.
