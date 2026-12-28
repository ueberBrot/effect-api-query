---
"@ueberbrot/effect-api-query": minor
---

**Breaking:** a custom runner now runs a whole stream fetch, so it must forward `signal`, and its timeouts, retries and limits cover the whole stream. Do not call a stream `queryFn` yourself; use `toStream()`.
