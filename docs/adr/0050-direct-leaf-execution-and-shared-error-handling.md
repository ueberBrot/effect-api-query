# Add direct leaf execution and shared error handling

Status: Accepted. Partially amends [ADR 0002](0002-let-call-sites-choose-query-or-mutation.md) and extends [ADR 0005](0005-preserve-the-cause-in-one-error-wrapper.md). Extended by [ADR 0060](0060-let-factories-own-a-layer-built-client.md) and [ADR 0062](0062-add-plain-error-and-snapshot-helpers.md). Later extended by `toStream` on streaming leaves, which returns the client's decoded Stream without a cache key; the caller runs it, so `dispose` neither waits for it nor stops it. The name is reserved in utility paths.

## Context

Applications sometimes need to call a ready client outside a TanStack Query view. Error handling for RPC and HTTP follows the same rules for typed failures, defects, and interruption.

## Decision

Expose `call` and `effect` on unary RPC and buffered HTTP leaves, including buffered multipart endpoints. Streaming leaves expose their stream views. Both methods accept the client's input and transport options. A queryable leaf also accepts its own prepared input. Direct execution generates no cache key and applies no Query view policies.

`call` runs through the leaf runtime, including any query-owner runner. It accepts an abort signal and preserves the successful value, including `undefined`. A failed Exit uses the existing adapter wrapper with operation `"call"`. HTTP uses decoded-only response mode.

`effect` returns the ready client's Effect, leaving execution, errors, and service provision to the caller.

Use `isEffectApiQueryError` and `getExecutionCause` across both wrappers. `getDeclaredError` from [ADR 0062](0062-add-plain-error-and-snapshot-helpers.md) reads the failure of a Cause with exactly one typed failure. It replaced `findDeclaredError` and `matchDeclaredError`. `retryExecutionError` delegates a Cause with one typed failure to the app's retry decision, up to three retries by default.

`HttpApiClient` reports an undecodable response on a declared error status, such as a gateway page, as two failures: the status, then the decoding failure. Both describe one response, so for an HTTP execution error the helpers treat the pair as one `HttpClientError`: the status, or the decoding failure when the body could not be read to its end. The two failures share the request. They do not always share the response, because Effect wraps it. Valid JSON that does not match the declared error counts as undecodable, because gateways also answer with JSON. A `SchemaError` names no request, so a status failure followed by any `SchemaError` counts as such a pair.

Effect wraps a response body that stops arriving in a `DecodeError`, as it does for a body that is not JSON. `retryExecutionError` treats a `DecodeError` as a lost connection when it has a cause other than a `SyntaxError`, an `AbortError`, or the `MaxBytesError` of a size limit. A response that breaks the contract carries no cause. Clients report a lost connection with different errors, and some read errors that never go away, such as corrupt compression, look the same. They cost up to three extra requests.

Both rules change retries only for queries and streams. These count as reads even over `POST`, because TanStack Query refetches them on focus and reconnect anyway. A mutation or a direct `call` can write, and the server may have finished the write before its answer was lost. For these, `retryExecutionError` passes on a Cause with exactly one failure and does not count a lost body as a reason to retry; a transient status still is one, as before. `isRetryableFailure` does not see the operation, so it judges a lost body by its status alone, and a `shouldRetry` that calls it does not repeat a write for that reason. A `shouldRetry` that accepts the failure itself still decides alone, because the app may know that the write is idempotent.

Reserve `call`, `effect`, and `queryFilter` as utility path segments.

## Consequences

Call sites choose between direct execution and the native Query views. Existing execution wrappers keep the full Cause, so apps can inspect defects, interruption, and multiple failures.
