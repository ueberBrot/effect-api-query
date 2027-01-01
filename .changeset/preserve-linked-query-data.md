---
"@ueberbrot/effect-api-query": patch
---

Keep shared references and cycles intact when generated queries reuse decoded results. If a row doubles as a Map key or a Set member, a refetch now preserves the incoming lookup result even when two rows have identical fields. The cache can take the whole incoming result when partial reuse would break a link.
