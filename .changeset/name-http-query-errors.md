---
"@ueberbrot/effect-api-query": patch
---

Show HTTP errors as `EffectHttpApiQueryError<...>` in editor hovers and compiler messages. Before, `useQuery(http.users.get.queryOptions({ input })).error` and other HTTP results showed an internal type named `Failure<...>`, which you cannot import.
