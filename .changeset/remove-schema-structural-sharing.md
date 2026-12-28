---
"@ueberbrot/effect-api-query": minor
---

**Breaking:** `schemaStructuralSharing` and `SchemaStructuralSharingOptions` are gone. Remove the `structuralSharing` setting that used it, because the default already keeps equal decoded values; for private fields or looser rules, see [Share Decoded Values](https://ueberbrot.github.io/effect-api-query/guides/share-decoded-values/).
