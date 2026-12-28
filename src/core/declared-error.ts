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

export type FailureOf<Error> = Error extends {
  readonly cause: Cause.Cause<infer Failure>;
}
  ? Failure
  : never;

export type Tagged<Failure> = Extract<Failure, { readonly _tag: string }>;

export type TaggedFailure<Error> = Tagged<ExecutionFailure<Error>>;

export type DeclaredErrorHandler<Failure, Result> = (
  failure: Failure
) => Result;

export type DeclaredErrorHandlers<Error> = {
  readonly [Tag in TaggedFailure<Error>["_tag"]]?: DeclaredErrorHandler<
    Extract<TaggedFailure<Error>, { readonly _tag: Tag }>,
    unknown
  >;
};

export type HandlerResult<Handlers> =
  NonNullable<Handlers[keyof Handlers]> extends infer Handler
    ? Handler extends (...args: never[]) => infer Result
      ? Result
      : never
    : never;

/** Options for building a TanStack Query retry predicate over execution errors. */
export interface RetryExecutionErrorOptions<Failure = unknown> {
  /**
   * Decides whether to retry a single typed failure. The default accepts what
   * `isRetryableFailure` accepts and, for queries and streams, a lost response body.
   */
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

const causeName = ({ cause }: HttpClientError.DecodeError) =>
  Predicate.hasProperty(cause, "name") ? cause.name : undefined;

const isUnreadBody = (reason: HttpClientError.DecodeError) =>
  reason.cause !== undefined && causeName(reason) !== "SyntaxError";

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

const onlyExecutionFailure = <Error>(error: Error) => {
  const [reason, ...rest] = getExecutionCause(error)?.reasons ?? [];

  return rest.length === 0 && reason?._tag === "Fail"
    ? Option.some(reason.error)
    : Option.none();
};

const singleExecutionFailure = <Error>(error: Error) => {
  const failure = onlyExecutionFailure(error);
  const reasons = getExecutionCause(error)?.reasons ?? [];

  return Option.isNone(failure) && isEffectHttpApiQueryError(error)
    ? undecodedErrorResponse(reasons)
    : failure;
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

/**
 * Matches the failure that `getDeclaredError` returns; defects, interruptions
 * and other composite Causes never match.
 */
export function findDeclaredError<
  Error,
  Tag extends Tagged<FailureOf<Error>>["_tag"],
>(
  error: Error,
  tag: Tag
): Option.Option<Extract<Tagged<FailureOf<Error>>, { readonly _tag: Tag }>>;
export function findDeclaredError<Error>(error: Error, tag: string) {
  const failure = singleExecutionFailure(error);

  return Option.isSome(failure) &&
    Predicate.hasProperty(failure.value, "_tag") &&
    failure.value._tag === tag
    ? failure
    : Option.none();
}

const isHandler = <Value>(
  value: Value
): value is Value & DeclaredErrorHandler<unknown, unknown> =>
  Predicate.isFunction(value);

/**
 * Handles the tagged failure that `getDeclaredError` returns. Calls `orElse`
 * with the original error for an unmatched tag, a non-execution error, a
 * defect, an interruption, or another composite Cause.
 */
export function matchDeclaredError<
  Error,
  const Handlers extends DeclaredErrorHandlers<Error>,
  Fallback,
>(
  error: Error,
  handlers: DeclaredErrorHandlers<Error> &
    Handlers &
    Record<Exclude<keyof Handlers, keyof DeclaredErrorHandlers<Error>>, never>,
  orElse: (error: Error) => Fallback
): HandlerResult<Handlers> | Fallback;
export function matchDeclaredError<Error, Handlers, Fallback>(
  error: Error,
  handlers: Handlers,
  orElse: (error: Error) => Fallback
) {
  const failure = singleExecutionFailure(error);

  if (
    Option.isSome(failure) &&
    Predicate.hasProperty(failure.value, "_tag") &&
    Predicate.isString(failure.value._tag) &&
    Predicate.hasProperty(handlers, failure.value._tag) &&
    Object.hasOwn(handlers, failure.value._tag)
  ) {
    const handler = handlers[failure.value._tag];

    if (isHandler(handler)) {
      return handler(failure.value);
    }
  }

  return orElse(error);
}

const hasTransientResponse = (
  response: HttpClientResponse.HttpClientResponse | undefined
) => response !== undefined && HttpClient.isTransientResponse(response);

const isRetryableRpcHttpError = ({
  kind,
  cause,
}: HttpClientError.HttpClientErrorSchema) =>
  kind === "TransportError" ||
  ((cause instanceof HttpClientError.StatusCodeError ||
    cause instanceof HttpClientError.DecodeError ||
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
 * or 504. Also returns `true` for an RPC client error other than a protocol
 * defect, and for an RPC HTTP error with one of those statuses. Returns
 * `false` for declared contract errors and every other value. RPC over HTTP
 * reports a non-RPC response body, such as a gateway error page, as a protocol
 * defect; add `HttpClient.filterStatusOk` to the protocol's client to make
 * those statuses retryable.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- A retry predicate classifies every typed failure of every contract.
export const isRetryableFailure = (failure: unknown): boolean =>
  HttpClient.isTransientError(failure) ||
  (HttpClientError.isHttpClientError(failure) &&
    hasTransientResponse(failure.response)) ||
  (Schema.is(RpcClientError.RpcClientError)(failure) &&
    isRetryableRpcReason(failure.reason));

const isLostBody = (reason: HttpClientError.DecodeError) =>
  isUnreadBody(reason) &&
  causeName(reason) !== "AbortError" &&
  !Predicate.isTagged(reason.cause, "MaxBytesError");

const isLostResponse = <Failure>(
  failure: Failure
): failure is Failure &
  (HttpClientError.HttpClientError | RpcClientError.RpcClientError) => {
  if (HttpClientError.isHttpClientError(failure)) {
    return failure.reason._tag === "DecodeError" && isLostBody(failure.reason);
  }

  return (
    Schema.is(RpcClientError.RpcClientError)(failure) &&
    failure.reason._tag === "HttpError" &&
    failure.reason.cause instanceof HttpClientError.DecodeError &&
    isLostBody(failure.reason.cause)
  );
};

const isRead = ({ operation }: ExecutionError<unknown>) =>
  operation !== "mutation" && operation !== "call";

/**
 * Builds a TanStack Query retry predicate. Only a single typed failure reaches
 * `shouldRetry`, and only while the zero-based failure count is below
 * `maxRetries`. Without `shouldRetry`, it retries the failures that
 * `isRetryableFailure` accepts.
 *
 * Queries and streams only read, so for them it also retries a response body
 * that is lost on the way, and passes on the `HttpClientError` of an HTTP error
 * response that cannot be decoded. A mutation or a direct `call` may have
 * finished its write by then.
 */
export const retryExecutionError =
  <Error = unknown>({
    shouldRetry,
    maxRetries = 3,
  }: RetryExecutionErrorOptions<ExecutionFailure<Error>> = {}): ((
    failureCount: number,
    error: Error
  ) => boolean) =>
  (failureCount, error) => {
    const reads = isEffectApiQueryError(error) && isRead(error);

    const failure = (reads ? singleExecutionFailure : onlyExecutionFailure)(
      error
    );

    if (!(failureCount < maxRetries) || Option.isNone(failure)) {
      return false;
    }

    return shouldRetry === undefined
      ? isRetryableFailure(failure.value) ||
          (reads && isLostResponse(failure.value))
      : shouldRetry(failure.value, failureCount);
  };
