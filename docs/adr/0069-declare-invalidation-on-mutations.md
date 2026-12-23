# Declare invalidation on mutations

Status: Accepted. Extends [ADR 0027](0027-opt-in-policy-composition-and-execution-interceptors.md) and [ADR 0032](0032-configure-utility-trees-and-require-stream-retention.md).

## Context

Applications repeated `onSuccess: () => queryClient.invalidateQueries(...)` for each mutation. A shared `onSuccess` disappears when a caller spreads the options and adds its own `onSuccess`, unless both scopes use `callbacks: "compose"`.

## Decision

The `mutation` configuration accepts `invalidates`: a list of utility nodes or native filters, or a function of `{ data, input }` that returns one. It is configuration only. Contracts stay free of cache rules, and `mutationOptions` gets no new call-site option.

The invalidation starts in the mutation function after the last interceptor succeeds. Call-site callbacks therefore cannot remove it. It uses the QueryClient from the mutation context, so a direct `call` does not invalidate.

The mutation does not wait for the refetches. A live query fetches until its stream ends, so waiting for a branch that contains one would leave the mutation pending forever.

An error in the target function does not reject the mutation. A rejection from the mutation function would trigger `retry` and repeat a write that succeeded. The error is reported as an unhandled rejection, as TanStack Query does for errors in its own error callbacks.

The most specific scope replaces broader ones, like other options. An empty list turns invalidation off.

## Consequences

One configuration map can hold the invalidation rules of an application. Applications that need the refetch result before the mutation settles still use `onSuccess`. Overlapping optimistic writes need their own settlement logic.
