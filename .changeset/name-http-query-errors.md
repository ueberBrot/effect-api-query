---
"@ueberbrot/effect-api-query": patch
---

Show the errors of HTTP queries, infinite queries, metadata queries, and mutations as `EffectHttpApiQueryError<...>` in editor hovers and compiler messages. Before, `useQuery(http.users.get.queryOptions({ input })).error` showed an internal type named `Failure<...>`, which you cannot import.
