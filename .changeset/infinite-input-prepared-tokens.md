---
"@ueberbrot/effect-api-query": patch
---

An infinite query page input that returns a prepared input token now fails with a `TypeError`. Before, the key used the prepared value while the request used the token, so an HTTP page request was sent without its request parts.
