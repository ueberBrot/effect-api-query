# Remove schemaStructuralSharing

Status: Accepted. Partially amends [ADR 0061](0061-move-specialist-exports-to-an-advanced-subpath.md) and [ADR 0067](0067-share-decoded-values-by-default.md).

## Context

ADR 0067 made decoded sharing the default and kept `schemaStructuralSharing` for private state and custom equivalences. The helper had its own walk. Setting it for one record turned off the default for every `Date`, `Option`, and `Map` beside that record. `Schema.is` ignores excess properties, so a parent that also had the record's fields counted as the record, and the cache kept a stale parent.

The default comparison already asks a class that implements Effect's `Equal`, at every depth.

## Decision

Remove `schemaStructuralSharing`. A class with private state implements `Equal`. A looser rule is a native `structuralSharing` function for the whole result.

## Consequences

One walk holds all container rules. No Schema decides what counts as a record, so the stale parent cannot occur in the library. A looser rule for one record inside a larger response needs a hand-written function. A class that the application cannot edit needs one too. Without such a function, a `Map` that only changed its order causes one more render, never stale data.
