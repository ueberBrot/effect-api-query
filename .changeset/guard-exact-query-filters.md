---
"@ueberbrot/effect-api-query": patch
---

Check the stored query key before applying an exact generated filter. A custom QueryClient hash collision can no longer make `queryFilter` or `createQueryFilter` select a different input or namespace.
