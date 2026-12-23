---
"@ueberbrot/effect-api-query": minor
---

Declare which queries a mutation invalidates. The mutation does not wait for the refetches.

```ts
configureUtils(rpc.users.create, {
  mutation: { invalidates: [rpc.users] },
});
```
