---
"@ueberbrot/effect-api-query": minor
---

Read a typed failure with `getDeclaredError(query.error)`. It returns the failure, or `undefined` for defects, interruptions, composite Causes, and other errors. `InferDeclaredError<typeof leaf>` names the failure union. Use `dehydrateQueries` and `hydrateQueries` to send contract-derived snapshots from the server to the browser without running Effects yourself. The snapshot holds only successful queries that are not fetching.
