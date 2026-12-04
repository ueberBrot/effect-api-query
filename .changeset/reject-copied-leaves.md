---
"@ueberbrot/effect-api-query": patch
---

`configureUtils` and `trackUtils` now reject leaves that a factory did not generate, including spread copies such as `{ ...rpc.users.get }`, with `TypeError("Expected a generated utility leaf")`. Pass the generated leaf itself.
