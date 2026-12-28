---
title: Handle Failures
description: Read declared failures, inspect RPC and HTTP Causes, and distinguish configuration and key errors.
---

A failed RPC or HTTP execution rejects with an execution error. The error wraps the complete Effect `Cause`. Most screens only need the typed failure that the contract declares, so start with `getDeclaredError`.

## Read the declared failure

Import `getDeclaredError` from `@ueberbrot/effect-api-query`. Pass it the error of a query or mutation. It accepts `null`, so you can pass `query.error` directly.

Declare the error in the contract. The quick starts declare none.

```ts
class NotFound extends Schema.TaggedError<NotFound>()(
  "NotFound",
  { id: Schema.Int },
  { httpApiStatus: 404 }
) {}
```

Set `error: NotFound` on the `users.get` RPC or endpoint. HTTP sends the error with `httpApiStatus`, and with status 500 if you omit it. RPC ignores the status. `user` is the result of a query for that RPC.

```ts
const failure = getDeclaredError(user.error);
if (failure?._tag === "NotFound") {
  console.log(`No user has ID ${failure.id}`);
}
```

`getDeclaredError` returns the typed failure when the Cause contains exactly one. It returns `undefined` in these cases:

- The value is not an RPC or HTTP execution error, or it is `null`.
- The Cause contains a defect or an interruption.
- The Cause contains more than one failure. One case is different: Effect reports an HTTP error response that it cannot decode, such as a gateway page, as two failures. The helpers return one `HttpClientError` for it.

The return type is the union of typed failures for that leaf. It includes declared errors, errors from the ready client or the Layer, and typed transport errors. To name that union, use `InferDeclaredError`.

```ts
type UserFailure = InferDeclaredError<typeof rpc.users.get>;
```

## Decide whether a retry can help

Import `isRetryableFailure` from `@ueberbrot/effect-api-query`. Pass it the failure from `getDeclaredError`. It returns `true` for transport failures and [transient HTTP statuses](/effect-api-query/guides/retry-queries/#retry-only-transient-failures), and `false` for declared errors, such as `NotFound`. Over HTTP, `getDeclaredError` returns a gateway error page as an `HttpClientError` with the status. The server may have finished a mutation before a transport failure or a transient status, so repeat it only if it is idempotent. Over RPC without `filterStatusOk`, a gateway error page fails with an `RpcClientError` whose reason is `RpcClientDefect`. `getDeclaredError` returns that error, and `isRetryableFailure` returns `false` for it. See [retry gateway errors over RPC](/effect-api-query/guides/retry-queries/#retry-gateway-errors-over-rpc).

```ts
const canRetry = failure !== undefined && isRetryableFailure(failure);
```

Show a retry button only when `canRetry` is `true`. A defect or an interruption gives `undefined` from `getDeclaredError`, so `canRetry` is `false`. To retry queries automatically with the same rule, set `retry: retryExecutionError()` on the QueryClient.

## Inspect the complete Cause

When an RPC returns a failed `Exit`, the query rejects with `EffectRpcQueryError`. Read the RPC tag, operation, and original Effect `Cause` from the error.

```ts
import { isEffectRpcQueryError } from "@ueberbrot/effect-api-query";
import { Cause } from "effect";

const logRpcError = (error: unknown) => {
  if (isEffectRpcQueryError(error)) {
    console.error(error.rpcTag, error.operation);
    console.error(Cause.pretty(error.cause));
  }
};
```

Review the Cause for private messages or transport values before logging it.

If stream consumption and cleanup both fail, the Cause retains both failures.

The error class tells you which stage failed.

- `EffectRpcQueryConfigError` reports invalid configuration during preparation or incompatible hashing during stream execution.
- `EffectRpcQueryKeyError` reports synchronous payload construction, encoding, or JSON key failures.
- `EffectRpcQueryError` wraps the failed RPC execution and its Cause.
- `EffectRpcQueryEmptyStreamError` means a live stream ended before its first value.

A runner that rejects without returning an `Exit` passes its rejection through. See [error codes](/effect-api-query/reference/errors/) for metadata, or [retry queries](/effect-api-query/guides/retry-queries/) to decide which failures to retry.

## Invalid input throws before the query starts

`queryOptions`, `queryKey`, and the other builders turn the input into a cache key when you call them. If that fails, the builder throws `EffectRpcQueryKeyError` or `EffectHttpApiQueryKeyError` at once. For example, a payload class or a Schema check rejects the input.

An infinite query builds the first page's input this way. It builds each later page's input when Query Core fetches that page. If the RPC constructor rejects a later page's input, the fetch fails with the same `EffectRpcQueryKeyError` and the code `PayloadConstructionFailed`, and the error appears in `query.error`.

In a component, the builder runs during render. The error therefore goes to the nearest error boundary, not to `query.error`. While user input is incomplete or invalid, pass `skipToken` as the input. See [conditional queries](/effect-api-query/guides/conditional-queries/).

## Inspect HTTP failures

Identify HTTP execution errors with `isEffectHttpApiQueryError` from `@ueberbrot/effect-api-query`. Read `apiId`, `groupId`, `endpoint`, `method`, and `operation` from the error. Use `Cause.findError` to inspect endpoint, middleware, Schema, or transport failures. Use `Cause.hasDies` and `Cause.hasInterrupts` for defects and interruption. A Cause can include several reasons.

The wrapper adds declaration identifiers. The original Cause can still contain request headers, bodies, URLs, responses, or Schema issue values. Review it before logging or exposing it.

`EffectHttpApiQueryConfigError` reports configuration failures during preparation or stream execution. `EffectHttpApiQueryKeyError` reports synchronous key preparation failures before the request runs.

The HTTP client encodes mutation input when the mutation runs. Its encoding failures become `EffectHttpApiQueryError`. Runner rejections and callback failures without a failed Exit pass through.

See the [HTTP factory reference](/effect-api-query/reference/http-builders/#cache-identity-and-failures) for key-error codes.

## Handle RPC and HTTP together

Use `isEffectApiQueryError` to narrow to either execution wrapper. `getDeclaredError` also works with both wrappers. Use `getExecutionCause(error)` to read the original Cause from either wrapper. It returns `undefined` for other errors.

## Match a tagged typed failure

`findDeclaredError` and `matchDeclaredError` are alternatives to `getDeclaredError`. Import them from `@ueberbrot/effect-api-query`. `error` is the execution error of `rpc.users.get`.

Use `findDeclaredError` to find a single failure with one tag. It returns an Effect `Option` typed to the selected tag. Import `Option` from `effect`.

```ts
const missing = findDeclaredError(error, "NotFound");
if (Option.isSome(missing)) {
  console.log(missing.value.id);
}
```

The helper accepts only tags in the failure union, including typed transport failures. It returns `Some` if the failure from `getDeclaredError` has that tag, and `None` otherwise. Keep the wrapper if you need the complete Cause. Validate untrusted input separately.

Use `matchDeclaredError` to handle selected tags. Each handler receives the failure for its tag. The fallback receives the original error if no handler matches, or if `getDeclaredError` returns `undefined` for it.

```ts
const message = matchDeclaredError(
  error,
  { NotFound: ({ id }) => `Could not find ${id}` },
  () => "The request failed"
);
```
