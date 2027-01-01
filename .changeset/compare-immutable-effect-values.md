---
"@ueberbrot/effect-api-query": patch
---

Fix refetches that failed when the cache compared two frozen `BigDecimal` values. The cache now compares the coefficient and scale without writing to either value. It also keeps incoming `BigDecimal`, `Duration`, and `DateTime` values with extra own properties so that changes to those fields stay visible.
