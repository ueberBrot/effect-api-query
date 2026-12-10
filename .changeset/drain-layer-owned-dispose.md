---
"@ueberbrot/effect-api-query": minor
---

`dispose()` on a Layer-owned utility tree now interrupts running queries and streams and waits for in-flight mutations and direct calls before it closes the runtime. Pass `dispose({ timeout })` to interrupt mutations and calls that are still running after that many milliseconds.
