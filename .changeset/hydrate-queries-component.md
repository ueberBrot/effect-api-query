---
"@ueberbrot/effect-api-query": minor
---

Add `HydrateQueries` to `@ueberbrot/effect-api-query/react`. It restores a `dehydrateQueries` snapshot before its children render:

```tsx
<HydrateQueries registry={registry} state={state}>
  <UserCard id={id} />
</HydrateQueries>
```
