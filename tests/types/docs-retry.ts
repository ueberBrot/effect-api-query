import { QueryClient } from "@tanstack/query-core";
import {
  configureUtils,
  createHttpApiQueryUtils,
  createRpcQueryUtils,
  getExecutionCause,
  isRetryableFailure,
  retryExecutionError,
  withRetryAfter,
} from "@ueberbrot/effect-api-query";
import { Cause, Layer, Result, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientError } from "effect/http";
import {
  HttpApi,
  HttpApiClient,
  HttpApiEndpoint,
  HttpApiGroup,
} from "effect/http-api";
import {
  Rpc,
  RpcClient,
  RpcClientError,
  RpcGroup,
  RpcSerialization,
} from "effect/rpc";
class NotFound extends Schema.TaggedError<
  NotFound,
  {
    readonly brand: unique symbol;
  }
>()("NotFound", {}) {}
class AuthenticationRequired extends Schema.TaggedError<
  AuthenticationRequired,
  {
    readonly brand: unique symbol;
  }
>()("AuthenticationRequired", {}) {}
class RetryLater extends Schema.TaggedError<
  RetryLater,
  {
    readonly brand: unique symbol;
  }
>()("RetryLater", {
  retryAfterMs: Schema.Finite,
}) {}
const ReadError = Schema.Union([NotFound, AuthenticationRequired, RetryLater]);
const readGroup = RpcGroup.make(
  Rpc.make("profile.read", { success: Schema.String, error: ReadError })
);
const readApi = HttpApi.make("profile-api").add(
  HttpApiGroup.make("profile").add(
    HttpApiEndpoint.get("read", "/profile", {
      success: Schema.String,
      error: ReadError,
    })
  )
);
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: retryExecutionError() } },
});
const retryLater = retryExecutionError({
  maxRetries: 2,
  shouldRetry: (failure) =>
    Schema.is(RetryLater)(failure) || isRetryableFailure(failure),
});
const protocol = RpcClient.layerProtocolHttp({
  url: "http://localhost:3000/rpc",
}).pipe(
  Layer.updateService(HttpClient.HttpClient, HttpClient.filterStatusOk),
  Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer])
);
const http = createHttpApiQueryUtils(readApi, {
  baseUrl: "http://localhost:3000",
  layer: FetchHttpClient.layer.pipe(withRetryAfter()),
});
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
        return Math.min(30000, Math.max(0, failure.success.retryAfterMs));
      }
    }
    return Math.min(1000 * 2 ** attemptIndex, 30000);
  },
});
const rpcReadOptions = (
  client: RpcClient.RpcClient.Flat<
    RpcGroup.Rpcs<typeof readGroup>,
    RpcClientError.RpcClientError
  >
) => {
  const rpc = createRpcQueryUtils<
    typeof readGroup,
    readonly ["profile-app"],
    RpcClientError.RpcClientError
  >(readGroup, { client, keyPrefix: ["profile-app"] });
  const read = configureUtils(rpc.profile.read, {
    query: retryPolicy(
      (failure) =>
        Schema.is(RpcClientError.RpcClientError)(failure) &&
        failure.reason._tag === "HttpError" &&
        failure.reason.kind === "TransportError"
    ),
  });
  return read.queryOptions();
};
const httpReadOptions = (client: HttpApiClient.ForApi<typeof readApi>) => {
  const http = createHttpApiQueryUtils(readApi, {
    client,
    keyPrefix: ["profile-app"],
  });
  const read = configureUtils(http.profile.read, {
    query: retryPolicy(
      (failure) =>
        HttpClientError.isHttpClientError(failure) &&
        failure.reason._tag === "TransportError"
    ),
  });
  return read.queryOptions();
};

void queryClient;
void retryLater;
void protocol;
void [http, rpcLayer, retryOtherFailures];
