import type * as Cause from "effect/Cause";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as RpcClientError from "effect/rpc/RpcClientError";
import * as Schema from "effect/Schema";

import { isEffectHttpApiQueryError } from "../http/errors";
import type { EffectHttpApiQueryError } from "../http/errors";
import { isEffectRpcQueryError } from "../rpc/errors";
import type { EffectRpcQueryError } from "../rpc/errors";

export type ExecutionError<Failure> =
  | EffectRpcQueryError<Failure>
  | EffectHttpApiQueryError<Failure>;

export type ExecutionFailure<Error> =
  ExecutionError<unknown> extends Error
    ? unknown
    : Error extends ExecutionError<infer Failure>
      ? Failure
      : never;

/** Options for building a TanStack Query retry predicate over execution errors. */
export interface RetryExecutionErrorOptions<Failure = unknown> {
  /** Decides whether to retry a single typed failure. Defaults to `isRetryableFailure`. */
  readonly shouldRetry?:
    | ((failure: Failure, failureCount: number) => boolean)
    | undefined;
  /** Maximum number of retries. Defaults to three. */
  readonly maxRetries?: number | undefined;
}

/** Recognizes RPC and HTTP execution errors from this JavaScript realm. */
export const isEffectApiQueryError = <Value>(
  value: Value
): value is Value & ExecutionError<unknown> =>
  isEffectRpcQueryError(value) || isEffectHttpApiQueryError(value);

/** Returns the original Effect Cause when this is an RPC or HTTP execution error. */
export function getExecutionCause<Error>(
  error: Error
): Cause.Cause<ExecutionFailure<Error>> | undefined;
export function getExecutionCause<Error>(error: Error) {
  return isEffectApiQueryError(error) ? error.cause : undefined;
}

const isUnreadBody = ({ cause }: HttpClientError.DecodeError) =>
  cause !== undefined &&
  !(Predicate.isError(cause) && cause.name === "SyntaxError");

const isAbortedOrTooLarge = ({ cause }: HttpClientError.DecodeError) =>
  Predicate.isTagged(cause, "MaxBytesError") ||
  (Predicate.isError(cause) && cause.name === "AbortError");

const undecodedErrorResponse = <Failure>([
  status,
  decoding,
  ...rest
]: readonly Cause.Reason<Failure>[]) => {
  if (
    rest.length > 0 ||
    status?._tag !== "Fail" ||
    decoding?._tag !== "Fail" ||
    !HttpClientError.isHttpClientError(status.error) ||
    status.error.reason._tag !== "StatusCodeError"
  ) {
    return Option.none();
  }

  if (Schema.isSchemaError(decoding.error)) {
    return Option.some(status.error);
  }

  if (
    !HttpClientError.isHttpClientError(decoding.error) ||
    decoding.error.reason._tag !== "DecodeError" ||
    decoding.error.request !== status.error.request
  ) {
    return Option.none();
  }

  return Option.some(
    isUnreadBody(decoding.error.reason) ? decoding.error : status.error
  );
};

const singleExecutionFailure = <Error>(error: Error) => {
  const reasons = getExecutionCause(error)?.reasons ?? [];
  const [reason] = reasons;

  if (reasons.length === 1 && reason?._tag === "Fail") {
    return Option.some(reason.error);
  }

  return isEffectHttpApiQueryError(error)
    ? undecodedErrorResponse(reasons)
    : Option.none();
};

/**
 * Returns the single typed failure of an RPC or HTTP execution error.
 * Returns `undefined` for other errors, defects, interruptions, and composite Causes.
 * An HTTP error response that cannot be decoded, such as a gateway page,
 * returns its `HttpClientError`.
 */
export function getDeclaredError<Error>(
  error: Error
): ExecutionFailure<Error> | undefined;
export function getDeclaredError<Error>(error: Error) {
  return Option.getOrUndefined(singleExecutionFailure(error));
}

const hasTransientResponse = (
  response: HttpClientResponse.HttpClientResponse | undefined
) => response !== undefined && HttpClient.isTransientResponse(response);

const isRetryableDecodeError = (reason: HttpClientError.DecodeError) =>
  isUnreadBody(reason)
    ? !isAbortedOrTooLarge(reason)
    : hasTransientResponse(reason.response);

const isRetryableRpcHttpError = ({
  kind,
  cause,
}: HttpClientError.HttpClientErrorSchema) =>
  kind === "TransportError" ||
  (cause instanceof HttpClientError.DecodeError &&
    isRetryableDecodeError(cause)) ||
  ((cause instanceof HttpClientError.StatusCodeError ||
    cause instanceof HttpClientError.EmptyBodyError) &&
    hasTransientResponse(cause.response));

const isRetryableRpcReason = (
  reason: RpcClientError.RpcClientError["reason"]
) =>
  reason._tag === "HttpError"
    ? isRetryableRpcHttpError(reason)
    : reason._tag !== "RpcClientDefect" && reason._tag !== "SocketUpgradeError";

/**
 * Returns `true` for a transient failure, as Effect's `HttpClient.isTransientError`
 * defines it: a `Cause.TimeoutError`, an HTTP client error from a failed
 * connection or a timeout, or a response with status 408, 429, 500, 502, 503,
 * or 504. Also returns `true` when the response body cannot be read to its end,
 * for example because the connection is lost, for an RPC client error other than a protocol defect, and for
 * an RPC HTTP error with one of those statuses. Returns `false` for declared
 * contract errors and every other value. RPC over HTTP reports a non-RPC
 * response body, such as a gateway error page, as a protocol defect; add
 * `HttpClient.filterStatusOk` to the protocol's client to make those statuses
 * retryable.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- A retry predicate classifies every typed failure of every contract.
export const isRetryableFailure = (failure: unknown): boolean =>
  HttpClient.isTransientError(failure) ||
  (HttpClientError.isHttpClientError(failure) &&
    (failure.reason._tag === "DecodeError"
      ? isRetryableDecodeError(failure.reason)
      : hasTransientResponse(failure.response))) ||
  (Schema.is(RpcClientError.RpcClientError)(failure) &&
    isRetryableRpcReason(failure.reason));

/**
 * Builds a TanStack Query retry predicate. Only single typed failures reach
 * `shouldRetry`, and only while the zero-based failure count is below `maxRetries`.
 * Without `shouldRetry`, only transient transport failures are retried.
 */
export const retryExecutionError =
  <Error = unknown>({
    shouldRetry = isRetryableFailure,
    maxRetries = 3,
  }: RetryExecutionErrorOptions<ExecutionFailure<Error>> = {}): ((
    failureCount: number,
    error: Error
  ) => boolean) =>
  (failureCount, error) => {
    const failure = singleExecutionFailure(error);

    return (
      failureCount < maxRetries &&
      Option.isSome(failure) &&
      shouldRetry(failure.value, failureCount)
    );
  };
