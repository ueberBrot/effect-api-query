# Add plain error and snapshot helpers

Status: Accepted. Extends [ADR 0047](0047-derive-hydration-codecs-from-contracts.md) and [ADR 0050](0050-direct-leaf-execution-and-shared-error-handling.md). Extended by [ADR 0068](0068-hydrate-snapshots-in-a-react-component.md).

## Context

Components read typed failures through `findDeclaredError`, which returns an `Option`, or through a handler map. Hydration required running registry Effects and editing `DehydratedState` by hand.

## Decision

`getDeclaredError(error)` returns the single typed failure, or `undefined` for other errors, defects, interruptions, and composite Causes. It accepts `null`. `InferDeclaredError<Leaf>` names the failure union of a leaf.

`dehydrateQueries(queryClient, registry)` dehydrates successful, settled queries that the registry recognizes, without mutations, and encodes them. `hydrateQueries(queryClient, registry, state)` decodes every entry before one native `hydrate` call. Both accept only registries whose codecs need no services, and both reject with the squashed failure.

## Consequences

Components narrow failures with a discriminated union. Codecs that need services keep the Effect path through `encodeQueries` and `decodeQueries`.
