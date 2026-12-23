---
"@ueberbrot/effect-api-query": minor
---

Declare which queries a mutation invalidates. The `mutation` configuration of `configureUtils`, `defineRpcPolicy`, and `defineHttpApiPolicy` accepts `invalidates`, a list of trees, branches, leaves, or query filters, or a function that chooses them from the result and the input:

```ts
const app = configureUtils(rpc, {
  paths: {
    "users.create": { mutation: { invalidates: [rpc.users] } },
    "users.rename": {
      mutation: {
        invalidates: ({ input }) => [
          rpc.users.get.queryFilter({ view: "query", input: { id: input.id } }),
        ],
      },
    },
  },
});
```

An `onSuccess` at the call site does not replace it. The mutation does not wait for the refetches.
