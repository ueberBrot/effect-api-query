---
"@ueberbrot/effect-api-query": minor
---

`dispose()` on a Layer-owned utility tree now interrupts running queries and streams and waits for in-flight mutations and direct calls before it closes the runtime. Pass `dispose({ timeoutMs })` to interrupt mutations and calls that are still running after that many milliseconds. `timeoutMs` accepts 0 to 2147483647 or `Infinity`, which means no limit; other values reject with a `TypeError`. The deadline only starts the interruption, so finalizers and Layer release can make `dispose` take longer.
