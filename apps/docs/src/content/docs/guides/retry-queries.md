---
title: Retry Queries
description: Reuse bounded read policies with typed Effect failures and native Query options.
---

In the browser, TanStack Query retries a failed query three times by default, even after a declared error. Set a retry predicate on the QueryClient to retry only failures that can go away.

## Retry only transient failures

Import `retryExecutionError` from `@ueberbrot/effect-api-query`. Pass it as the `retry` default of your QueryClient.

```ts
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: retryExecutionError() } },
});
```

Without arguments, `retryExecutionError()` uses `isRetryableFailure` and allows up to three retries. `isRetryableFailure(failure)` returns `true` for RPC and HTTP transport failures, such as a lost connection or a timeout. It also returns `true` for HTTP status 408, 429, 500, 502, 503, and 504, the same statuses that Effect retries. It returns `false` for other statuses, such as 501. It returns `false` for declared errors, such as `NotFound`. `retryExecutionError` calls it only for a typed failure, so it never retries a defect or an interruption. A defect is an unexpected error, such as a bug. An interruption is a cancelled run.

The package does not change the TanStack Query defaults. Your app opts in when it sets `retry`.

To keep these rules and also retry your own error, import `isRetryableFailure` and call it inside `shouldRetry`.

```ts
const retryLater = retryExecutionError({
  maxRetries: 2,
  shouldRetry: (failure) =>
    Schema.is(RetryLater)(failure) || isRetryableFailure(failure),
});
```

### Retry gateway errors over RPC

The RPC client over HTTP reads the response body, but it does not check the HTTP status. A proxy or gateway can answer with status 502 or 503 and an HTML page or an empty body. The RPC client cannot decode that body, so it fails with an `RpcClientDefect`. This defect does not carry the status. `isRetryableFailure` returns `false` for it, because a defect usually means that the client and the server do not match.

To retry these gateway errors, add `HttpClient.filterStatusOk` to the HTTP client of the RPC protocol. This client then rejects every status outside 200 to 299. Import `HttpClient` from `effect/http`.

```ts
const protocol = RpcClient.layerProtocolHttp({
  url: "http://localhost:3000/rpc",
}).pipe(
  Layer.updateService(HttpClient.HttpClient, HttpClient.filterStatusOk),
  Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer])
);
```

The failure is now an `HttpError` with the status, so `isRetryableFailure` retries 502, 503, and 504. The RPC server sends every RPC result with status 200, also a declared error. So the filter does not change how a declared error reaches your app.

## Bind a policy to one leaf

Set a shared retry policy with `configureUtils`, then use the configured leaf at each call site. Options retain native input, `select`, and initial-data types. Local options override shared defaults.

The policy below allows two retries for `RetryLater` or an approved transport failure, for up to three executions. Use it for reads that are safe to repeat when the transport leaves retries to the app.

### Share the decision and delay

Import `getExecutionCause` and `retryExecutionError` from `@ueberbrot/effect-api-query`. Import `Cause`, `Result`, and `Schema` from `effect`. Declare `RetryLater` with a finite `retryAfterMs` field and share the helper between RPC and HTTP.

```ts
const retryPolicy = (isTransient: (failure: unknown) => boolean) => ({
  retry: retryExecutionError({
    maxRetries: 2,
    shouldRetry: (failure) =>
      Schema.is(RetryLater)(failure) || isTransient(failure),
  }),
  retryDelay: (attemptIndex: number, error: unknown) => {
    const cause = getExecutionCause(error);
    if (cause) {
      const failure = Cause.findError(cause);
      if (Result.isSuccess(failure) && Schema.is(RetryLater)(failure.success)) {
        return Math.min(30_000, Math.max(0, failure.success.retryAfterMs));
      }
    }
    return Math.min(1_000 * 2 ** attemptIndex, 30_000);
  },
});
```

`retryExecutionError` calls `shouldRetry` only for a single typed failure from either execution wrapper. It stops on defects, interruptions, composite Causes, and unwrapped runner failures. Omit `maxRetries` to allow up to three retries. Omit `shouldRetry` to use `isRetryableFailure`.

### Bind a typed RPC policy

Import `configureUtils` from `@ueberbrot/effect-api-query`. Import `RpcClientError` from `effect/rpc`. After you build `rpc`, attach the policy to the profile read.

```ts
const read = configureUtils(rpc.profile.read, {
  query: retryPolicy(
    (failure) =>
      Schema.is(RpcClientError.RpcClientError)(failure) &&
      failure.reason._tag === "HttpError" &&
      failure.reason.kind === "TransportError"
  ),
});
return read.queryOptions();
```

This example retries only RPC failures from HTTP transport. Configure WebSocket or worker reconnects where you own the transport.

### Bind the same decision to HTTP

Import `HttpClientError` from `effect/http`. Reuse the helper with HTTP's transport classifier.

```ts
const read = configureUtils(http.profile.read, {
  query: retryPolicy(
    (failure) =>
      HttpClientError.isHttpClientError(failure) &&
      failure.reason._tag === "TransportError"
  ),
});
return read.queryOptions();
```

The policy stops on encoding, decoding, response, `NotFound`, and authentication failures. Restore an expired session before invalidating its queries.

See the [compiled example](https://github.com/ueberBrot/effect-api-query/blob/main/tests/types/docs-retry.ts) for both contracts and factories. See [defaults and policies](/effect-api-query/guides/query-defaults/) for precedence.

## Set defaults deliberately

| Execution | Native retry default without application overrides |
| --- | --- |
| Browser query observer, such as `useQuery` | Three retries after the initial attempt |
| Server query observer | Zero retries |
| Imperative `queryClient.query` and `queryClient.infiniteQuery` | Retries disabled |
| Mutation | Retries disabled |

These defaults treat every error the same, including declared errors. QueryClient defaults still apply. Set `retry: retryExecutionError()` to retry only transient failures, `retry: 2` for up to three runs, or `retry: false` for one.

Choose one layer to retry. Two retries in TanStack and two per run in Effect can make nine client attempts. If you need to retry a stream's pulls, attach recovery to consumption. Restart only operations that are safe to repeat. Stream policies still control cache writes. Retrying a mutation requires application idempotency.

`retryDelay` takes a zero-based index and returns milliseconds. Keep it free of side effects because Query Core can evaluate it for the final failure. This recipe caps both server delays and exponential backoff at 30 seconds.

## Handle preparation before execution

Build options inside `try` if input or custom encoders can fail. Factory, builder, and key failures throw before execution and bypass retry. Page mappers run during execution and pass thrown errors through. The ready client encodes mutation input inside Effect, so failures carry a Cause.

Keep hashing stable while entries are cached. Retrying `UnsupportedQueryHash` cannot fix incompatible hashing. Retire the cache before changing its hasher. See [error handling](/effect-api-query/guides/handle-failures/) and [stream execution](/effect-api-query/concepts/client-lifecycle/#stream-creation-and-consumption).
