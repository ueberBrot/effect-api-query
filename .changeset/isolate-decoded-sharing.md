---
"@ueberbrot/effect-api-query": patch
---

Concurrent queries now respect each QueryClient's sharing policy even when both receive the same object. Refetches also replace arrays whose symbol or non-enumerable properties changed.
