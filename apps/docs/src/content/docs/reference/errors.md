---
title: Errors
description: Configuration, key-generation, and execution errors for RPC and HTTP.
---

## `EffectRpcQueryConfigError`

Factory or builder configuration failures throw synchronously. Incompatible hashing can also fail during stream execution. Read `code` to locate the problem.

- `InvalidMaxChunks`: retention is neither a positive safe integer nor `"unbounded"`.
- `InvalidRefetchMode`: a streamed-query mode is not `reset`, `append`, or `replace`.
- `InvalidKeyPrefix`
- `InvalidRpcClient`: the client is not a usable RPC client. In the Layer form, this means the Layer did not provide `RpcClient.Protocol` at runtime. The error is a defect in the execution Cause.
- `UtilsDisposed`: a Layer-owned tree started an execution after `dispose()` was called. The error is a defect in the execution Cause.
- `InvalidRpcPath`
- `RpcPathCollision`: two paths collide. In the Layer form, a top-level path named `dispose` also collides.
- `MissingKeyEncoder`
- `UnknownKeyEncoder`
- `UnsupportedQueryHash`: a builder received `queryKeyHashFn` or `queryHash`. During stream execution, this code also reports a default hash mismatch or a conflicting cached identity.

The error can also expose `rpcTag`, `path`, and an underlying `cause`.

## `EffectRpcQueryKeyError`

An RPC key preparation failure throws before execution. The error exposes `rpcTag`, `cause`, and a code. A later infinite query page whose input the RPC constructor rejects fails its fetch with `PayloadConstructionFailed`.

- `PayloadConstructionFailed`
- `PayloadEncodingFailed`
- `KeyEncoderFailed`
- `InvalidKeyValue`

## `EffectRpcQueryError<E>`

This error wraps a failed RPC `Exit`. It exposes `rpcTag`, `operation`, and the complete `Cause.Cause<E>`. In the Layer form, a failed Layer build also produces this error, with the Layer error in the Cause. Use `isEffectRpcQueryError(value)` in the same JavaScript realm. For unary RPCs, `operation` is `call`, `query`, `infinite`, or `mutation`.

Streaming failures use `streamed` or `live` and retain the complete Cause, including cleanup failures.

If the runner rejects without returning an Exit, its rejection passes through.

## `EffectRpcQueryEmptyStreamError`

This error means a live stream ended before its first value. It exposes `rpcTag`. A new unseeded accumulated query can succeed with `[]`.

## `EffectHttpApiQueryConfigError`

HTTP factory and builder failures throw synchronously. Incompatible hashing can also fail during stream execution. Read `code` to locate the problem.

- `InvalidMaxChunks`: retention is neither a positive safe integer nor `"unbounded"`.
- `InvalidRefetchMode`: a streamed-query mode is not `reset`, `append`, or `replace`.
- `InvalidMaxEventSize`: an SSE parser limit is not a positive safe integer.
- `InvalidSseOptions`: `sseOptions.dispatchEmptyNamedEvents` is not a boolean.
- `InvalidKeyPrefix`
- `InvalidHttpClient`: a ready client is not an object or lacks a function for a generated endpoint, and the factory throws. In the Layer form, the Layer did not provide an `HttpClient` at runtime, and the error is a defect in the execution Cause.
- `UtilsDisposed`: a Layer-owned tree started an execution after `dispose()` was called. The error is a defect in the execution Cause.
- `InvalidEndpointPath`
- `EndpointPathCollision`: two paths collide. In the Layer form, a top-level path named `dispose` also collides.
- `MissingKeyEncoder`
- `UnknownKeyEncoder`
- `UnsupportedEndpointMetadata`
- `UnsupportedQueryHash`: a builder received `queryKeyHashFn` or `queryHash`. During stream execution, this code also reports a default hash mismatch or a conflicting cached identity.

The error exposes `apiId`. When available, it also exposes `groupId`, `endpoint`, `method`, `path`, and an underlying `cause`.

## `EffectHttpApiQueryKeyError`

This error throws during key preparation, before the client runs. It exposes `apiId`, `groupId`, `endpoint`, `method`, `cause`, and a code.

- `RequestEncodingFailed`
- `KeyEncoderFailed`
- `InvalidKeyValue`

[HTTP cache identity and failures](/effect-api-query/reference/http-builders/#cache-identity-and-failures) describes each code's trigger.

## `EffectHttpApiQueryError<E>`

This error wraps a failed HTTP `Exit`. It exposes `apiId`, `groupId`, `endpoint`, `method`, `operation`, and `Cause.Cause<E>`. In the Layer form, a failed Layer build also produces this error, with the Layer error in the Cause. Operations are `call`, `query`, `infinite`, `mutation`, `metadata`, `streamed`, and `live`. Use `isEffectHttpApiQueryError(value)` in the same JavaScript realm.

The Cause retains endpoint, middleware, Schema, and transport failures, including defects and interruption. SSE can also report declared event errors, `Sse.Retry`, and `Sse.SseError`. Inspect the Cause for private values before logging it. Runner rejections without an Exit pass through.

Use `getDeclaredError` to read the single typed failure from either execution error. See [handle failures](/effect-api-query/guides/handle-failures/).

## `EffectHttpApiQueryEmptyStreamError`

This error means a live HTTP stream ended before its first value. It exposes the API, group, endpoint, method, and operation `live`. A decoded `undefined` counts as an emission and becomes `null`. A header wrapper keeps its body. Empty accumulated streams follow their refetch policy.

## `QueryClientOperationError`

Import this class from `@ueberbrot/effect-api-query/advanced`. The Effect cache bridge wraps native rejections and synchronous callback failures in this class. Its `cause: unknown` contains the original value, including any adapter error and full Effect Cause. Shared query work can come from a different caller. Validate a recognized failure before reading its fields. See [query effects](/effect-api-query/guides/query-effects/).

Interrupt an Effect waiter to stop its wait. To stop shared work, call `queryEffects.cancel`. Interrupting `queryEffects.streamSnapshot` cancels its exclusive capture.

## `QueryDescriptorError`

Import this class from `@ueberbrot/effect-api-query/advanced`. Capture or rebinding throws this error before execution.

| Code           | Meaning                                                    |
| -------------- | ---------------------------------------------------------- |
| `Malformed`    | The envelope does not match the descriptor format.         |
| `Incompatible` | The contract identifier, operation prefix or view differs. |
| `Input`        | Input encoding, decoding or preparation failed.            |
| `Identity`     | Input no longer has the same canonical meaning.            |

See [loader descriptors](/effect-api-query/guides/loader-descriptors/) for capture, rebinding, and failure handling.
