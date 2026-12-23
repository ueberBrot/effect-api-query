---
"@ueberbrot/effect-api-query": minor
---

Add `HydrateQueries` to `@ueberbrot/effect-api-query/react`. It decodes a snapshot from `dehydrateQueries` and puts it in the cache before its children render:

```tsx
<HydrateQueries registry={registry} state={state}>
  <UserCard id={id} />
</HydrateQueries>
```

It replaces the `use(hydrateQueries(...))` component from the Next.js guide. Server-rendered HTML contains the data, and queries that the cache already holds change only after commit, like with TanStack Query's `HydrationBoundary`. Codecs that decode asynchronously need React 19.
