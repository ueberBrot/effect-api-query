# Hydrate snapshots in a React component

Status: Accepted. Extends [ADR 0048](0048-add-optional-react-subpath-wiring.md) and [ADR 0062](0062-add-plain-error-and-snapshot-helpers.md).

## Context

`hydrateQueries` returns a Promise. A React application had to start it during render, cache the Promise per QueryClient and snapshot, and suspend on it. The Next.js guide contained 30 lines for this. That recipe also suspended on every first render and changed existing queries during render, which the native `HydrationBoundary` avoids.

## Decision

The `./react` subpath exports `HydrateQueries` with the props `registry`, `state`, `queryClient`, and `children`. It decodes the snapshot and renders the native `HydrationBoundary` with the decoded data, so Query keeps control of when new and existing queries change.

Decoding runs synchronously when every codec is synchronous, which is the case for contract-derived codecs of ordinary Schemas. Then the component never suspends. A codec that decodes asynchronously suspends through `React.use`. React 18 has no `use`, so the component throws an error that names `hydrateQueries` as the alternative. The code reads `use` through a computed key, because webpack rejects a build that names an export React 18 does not have. A semguard rule checks this. Results are kept per registry and snapshot object.

## Consequences

Server-rendered HTML contains the data. A new snapshot object on each render is decoded each time. The registry is a prop, so a Next.js application still writes one small Client Component that binds it. Codecs that need services keep the Effect path.
