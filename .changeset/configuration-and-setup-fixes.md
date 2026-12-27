---
"@ueberbrot/effect-api-query": patch
---

Fix several small configuration and setup problems:

- `configureUtils` merges a `paths` entry with a later policy for the same leaf, and accepts `undefined` entries.
- `queryFilter` throws when it gets an `input` that cannot narrow the filter. Before, it silently matched every input.
- Schema structural sharing follows the default options of the key, not only those of the `QueryClient`.
- `trackUtils` accepts a tree without operations, and a key encoder group set to `undefined` is ignored.
- The error for a missing client names the `layer` and `client` options.
