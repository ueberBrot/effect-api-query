import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Headers from "effect/http/Headers";
import type * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";

/** Limits for {@link withRetryAfter}. */
export interface RetryAfterOptions {
  /**
   * How often a request is sent again.
   * @default 3
   */
  readonly maxRetries?: number;
  /**
   * The longest wait before one retry. If the server asks for more, its response is returned at
   * once.
   * @default "30 seconds"
   */
  readonly maxDelay?: Duration.Input;
}

const finalRequests = new WeakSet<HttpClientRequest.HttpClientRequest>();

/** Recognizes a request that {@link withRetryAfter} gave up on. */
export const isFinalRequest = (request: HttpClientRequest.HttpClientRequest) =>
  finalRequests.has(request);

const refusedStatuses = new Set([429, 503]);

const isReadOnce = (body: HttpBody.HttpBody): boolean =>
  body._tag === "Stream" ||
  (body._tag === "Raw" &&
    (body.body instanceof ReadableStream ||
      Predicate.hasProperty(body.body, Symbol.asyncIterator)));

const asksForRetry = ({
  headers,
  request,
  status,
}: HttpClientResponse.HttpClientResponse): boolean => {
  const { "retry-after": retryAfter } = headers;

  return (
    refusedStatuses.has(status) &&
    !isReadOnce(request.body) &&
    retryAfter !== undefined &&
    Result.isSuccess(Headers.parseRetryAfter(retryAfter))
  );
};

/**
 * Makes the HTTP client of a Layer follow the `Retry-After` header. When a server answers with
 * status 429 or 503 and this header, the client waits as long as the server asks and sends the
 * request again. Servers send both statuses when they refuse a request, so this also covers
 * mutations. A gateway can send 503 after it forwarded a request, so a write that must not run
 * twice has to be idempotent. A request with a streamed body is sent once. After the last retry,
 * or if the server asks for more than `maxDelay`, `retryExecutionError` does not retry the request
 * either.
 * @example
 * ```ts
 * createHttpApiQueryUtils(Api, {
 *   baseUrl,
 *   layer: FetchHttpClient.layer.pipe(withRetryAfter()),
 * });
 * ```
 */
export const withRetryAfter = ({
  maxDelay = "30 seconds",
  maxRetries = 3,
}: RetryAfterOptions = {}) => {
  const isShortEnough = HttpClient.retryAfterAtMost(maxDelay);

  const schedule =
    Schedule.identity<HttpClientResponse.HttpClientResponse>().pipe(
      Schedule.while((metadata) => {
        if (!asksForRetry(metadata.input)) {
          return false;
        }

        const retries =
          metadata.attempt <= maxRetries && isShortEnough(metadata);

        if (!retries) {
          finalRequests.add(metadata.input.request);
        }

        return retries;
      })
    );

  return <Services, Error, Requirements>(
    layer: Layer.Layer<HttpClient.HttpClient | Services, Error, Requirements>
  ): Layer.Layer<HttpClient.HttpClient | Services, Error, Requirements> =>
    layer.pipe(
      Layer.flatMap((context) =>
        Layer.succeedContext(
          Context.add(
            context,
            HttpClient.HttpClient,
            HttpClient.retryTransient(
              Context.get(context, HttpClient.HttpClient),
              { retryOn: "response-only", schedule }
            )
          )
        )
      )
    );
};
