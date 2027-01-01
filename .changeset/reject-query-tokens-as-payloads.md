---
"@ueberbrot/effect-api-query": patch
---

Reject `skipToken` and prepared input handles as mutation variables, page mapper results, and inputs to `prepareInput`. `call`, `effect`, and `toStream` also reject `skipToken`. Previously a permissive payload schema could let these values reach the client. Pass raw input for writes and pages, and pause a query with `input: skipToken` on its options.
