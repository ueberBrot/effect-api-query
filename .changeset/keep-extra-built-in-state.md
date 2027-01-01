---
"@ueberbrot/effect-api-query": patch
---

Preserve extra fields on URLs and byte arrays after a refetch. The cache now uses the incoming built-in value when it has custom properties, including getters that shadow native members. Byte views with detached buffers or more than 64 KiB also keep the incoming reference to avoid enumerating a key per byte on large responses.
