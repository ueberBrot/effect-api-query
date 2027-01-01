---
"@ueberbrot/effect-api-query": patch
---

Keep incoming records and arrays with own getters or setters when comparing query data. Refetching a value with a throwing getter no longer turns a successful response into a cache error. Unchanged ordinary entries still share references, including entries beside fields named `__proto__` or `constructor`.
