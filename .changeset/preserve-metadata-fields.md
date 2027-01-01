---
"@ueberbrot/effect-api-query": patch
---

Preserve `data`, `status` and `headers` in HTTP metadata snapshots when an interceptor or a custom `structuralSharing` function returns inherited or non-enumerable fields. The snapshot keeps the decoded body and copies the headers without freezing the caller's objects.
