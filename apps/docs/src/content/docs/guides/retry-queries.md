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

Without arguments, `retryExecutionError()` uses `isRetryableFailure` and allows up to three retries. `isRetryableFailure(failure)` returns `true` for RPC and HTTP transport failures, such as a refused connection or a timeout. It also returns `true` for HTTP status 408, 429, 500, 502, 503, and 504, the same statuses that Effect retries. It returns `false` for other statuses, such as 501. It returns `false` for declared errors, such as `NotFound`. `retryExecutionError` calls it only for a typed failure, so it never retries a defect or an interruption. A defect is an unexpected error, such as a bug. An interruption is a cancelled run.

Queries and streams count as reads, even over `POST`, because TanStack Query refetches them anyway. For them, `retryExecutionError()` also retries a connection that is lost while the response body arrives. Effect reports a body that is damaged on the way, such as corrupt compression, the same way, so it is retried too. For a mutation or a direct `call`, a lost body alone is no reason to retry, because the server may have finished the write.

`retryExecutionError()` still repeats a mutation or a `call` after a timeout, another transport failure, or a transient status, and those can also follow a finished write. So use it for them only if the write is idempotent. Your own `shouldRetry` decides alone, for writes too.

A stream that loses its connection after some values starts again from the beginning. With `refetchMode: "append"`, the new values are added after the ones already in the cache, so a server that replays its history creates duplicates. Set `retry: false` for such a query, or use `reset`.

The package does not change the TanStack Query defaults. Your app opts in when it sets `retry`.

A `shouldRetry` of your own replaces these rules. To keep retrying transport failures and transient statuses, import `isRetryableFailure` and call it inside. It does not accept a lost body on another status, because it cannot see whether the request wrote.

```ts
const retryLater = retryExecutionError({
  maxRetries: 2,
  shouldRetry: (failure) =>
    Schema.is(RetryLater)(failure) || isRetryableFailure(failure),
});
```

### Retry gateway errors over RPC

RPC over HTTP does not check the HTTP status by itself. If a proxy answers with 502 and an HTML page, the RPC client fails with an `RpcClientError` whose reason is `RpcClientDefect`. `isRetryableFailure` returns `false` for it, so it is not retried.

To retry these errors, add `HttpClient.filterStatusOk` to the HTTP client of the RPC protocol, as in the [quick start](/effect-api-query/getting-started/quick-start/#create-the-utilities). Import `HttpClient` from `effect/http`.

```ts
const protocol = RpcClient.layerProtocolHttp({
  url: "http://localhost:3000/rpc",
}).pipe(
  Layer.updateService(HttpClient.HttpClient, HttpClient.filterStatusOk),
  Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer])
);
```

Now a 502 fails as an `HttpError` with the status, and `isRetryableFailure` retries it. Declared errors do not change, because the RPC server sends them with status 200.

## Follow Retry-After

A busy server can answer with status 429 or 503 and a `Retry-After` header. Add `withRetryAfter()` to your HTTP client Layer. The client then waits as long as the server asks and sends the request again.

```ts
const http = createHttpApiQueryUtils(readApi, {
  baseUrl: "http://localhost:3000",
  layer: FetchHttpClient.layer.pipe(withRetryAfter()),
});
```

For RPC over HTTP, add it to the HTTP client that you provide to the protocol:

```ts
const rpcLayer = RpcClient.layerProtocolHttp({
  url: "http://localhost:3000/rpc",
}).pipe(
  Layer.provide([
    RpcSerialization.layerJson,
    FetchHttpClient.layer.pipe(
      withRetryAfter({ maxRetries: 2, maxDelay: "10 seconds" })
    ),
  ])
);
```

| Option | Default | Meaning |
| --- | --- | --- |
| `maxRetries` | `3` | How often a request is sent again |
| `maxDelay` | `"30 seconds"` | The longest wait before one retry. If the server asks for more, the request fails at once |

This applies to every request of the tree: queries, mutations, streams, and direct calls. The query keeps fetching during the wait. If you cancel it, the wait ends.

A gateway can send 503 after it forwarded the request, and the retry then runs a mutation twice. If a write must not run twice, make it idempotent. A request with a streamed body is sent once, because the body cannot be read again.

If the browser calls another origin, the server must send `Access-Control-Expose-Headers: Retry-After`. Without it, the browser hides the header and the client does not wait.

After the last retry, the query fails, and the `retry` option of TanStack Query applies. `retryExecutionError()` also retries status 429 and 503, but after a much shorter delay. To prevent these extra retries, exclude responses with the header. An RPC failure keeps the HTTP error in `reason.cause`:

```ts
const refusedResponse = (failure: unknown) => {
  const error =
    Schema.is(RpcClientError.RpcClientError)(failure) &&
    failure.reason._tag === "HttpError"
      ? failure.reason.cause
      : failure;
  return HttpClientError.isHttpClientError(error) ||
    error instanceof HttpClientError.StatusCodeError
    ? error.response
    : undefined;
};

const retryOtherFailures = retryExecutionError({
  shouldRetry: (failure) =>
    isRetryableFailure(failure) &&
    refusedResponse(failure)?.headers["retry-after"] === undefined,
});
```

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

`retryExecutionError` calls `shouldRetry` only for a single typed failure from either execution wrapper. It stops on defects, interruptions, composite Causes, and unwrapped runner failures. For a query or stream, an HTTP error response that cannot be decoded counts as one failure, its `HttpClientError`. For a mutation or a direct `call`, `shouldRetry` receives it only if the endpoint does not declare that status.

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

This example retries only RPC failures from HTTP transport. For a WebSocket, see [recover from a lost connection](/effect-api-query/guides/websocket-clients/#recover-from-a-lost-connection).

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

TanStack Query does not count the retries of `withRetryAfter`. Choose one layer to retry other failures. Two retries in TanStack and two per run in Effect can make nine client attempts. If you need to retry a stream's pulls, attach recovery to consumption. Restart only operations that are safe to repeat. Stream policies still control cache writes. Retrying a mutation requires application idempotency.

`retryDelay` takes a zero-based index and returns milliseconds. Keep it free of side effects because Query Core can evaluate it for the final failure. This recipe caps both server delays and exponential backoff at 30 seconds.

## Handle preparation before execution

Build options inside `try` if input or custom encoders can fail. Factory, builder, and key failures throw before execution and bypass retry. Page mappers run during execution and pass thrown errors through. The client encodes mutation input inside Effect, so failures carry a Cause.

Keep hashing stable while entries are cached. Retrying `UnsupportedQueryHash` cannot fix incompatible hashing. Retire the cache before changing its hasher. See [error handling](/effect-api-query/guides/handle-failures/) and [stream execution](/effect-api-query/concepts/client-lifecycle/#stream-creation-and-consumption).
