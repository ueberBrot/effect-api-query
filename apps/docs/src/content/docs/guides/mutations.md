---
title: Mutations
description: Run a typed RPC or HTTP mutation and invalidate affected queries.
---

Use the utilities from the [RPC quick start](/effect-api-query/getting-started/quick-start/) or [HTTP quick start](/effect-api-query/getting-started/http-quick-start/). Here `users.create` takes a name and returns a user.

## Execute a write

Pass the options to your framework's mutation hook, and pass the variables to each `mutate` call. In React, import `useMutation` from `@tanstack/react-query`.

```tsx
const CreateUser = () => {
  const createUser = useMutation(
    rpc.users.create.mutationOptions({
      onSuccess: () =>
        queryClient.invalidateQueries({ queryKey: rpc.users.key() }),
    })
  );
  return (
    <>
      <button
        disabled={createUser.isPending}
        onClick={() => {
          createUser.mutate({ name: "Ada" });
        }}
      >
        Add Ada
      </button>
      {createUser.isError ? <p role="alert">Could not add the user.</p> : null}
    </>
  );
};
```

Outside a component, import `MutationObserver` from `@tanstack/query-core`.

```ts
const createUser = new MutationObserver(
  queryClient,
  rpc.users.create.mutationOptions({
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: rpc.users.key() }),
  })
);
const created = await createUser.mutate({ name: "Ada" });
```

For HTTP, pass the full decoded request as the mutation variables, in a hook or in an observer.

```ts
const createHttpUser = new MutationObserver(
  queryClient,
  http.users.create.mutationOptions({
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: http.users.key() }),
  })
);
const createdHttpUser = await createHttpUser.mutate({
  payload: { name: "Ada" },
});
```

Callbacks infer the result, variables, and execution error types. Mutation keys identify the operation. They exclude variables. A successful mutation can return `undefined`.

## Choose cache updates

The examples mark the affected user queries stale. TanStack Query refetches active matches by default. To declare this once for every caller, list the queries in [`mutation.invalidates`](/effect-api-query/guides/query-defaults/#invalidate-queries-after-a-mutation). You can also use `setQueryData` with a known result, or apply an [optimistic write](/effect-api-query/guides/optimistic-writes/) before the response arrives.

Use a mutation for [buffered HTTP uploads](/effect-api-query/guides/http-queries-and-mutations/#upload-a-file). See [handle failures](/effect-api-query/guides/handle-failures/) for errors and [cancellation](/effect-api-query/guides/cancellation/#request-server-cancellation-explicitly) for long-running writes.
