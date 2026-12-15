import * as Effect from "effect/Effect";
import type * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

export const makeStubHttpClient = <
  ApiId extends string,
  Groups extends HttpApiGroup.Constraint,
>(
  api: HttpApi.HttpApi<ApiId, Groups>,
  respond: (
    request: HttpClientRequest.HttpClientRequest,
    signal: AbortSignal
  ) => Response
) =>
  HttpApiClient.makeWith(api, {
    baseUrl: "https://example.test",
    httpClient: HttpClient.make((request, _url, signal) =>
      Effect.sync(() =>
        HttpClientResponse.fromWeb(request, respond(request, signal))
      )
    ),
  });

export const makeUnusedHttpClient = <
  ApiId extends string,
  Groups extends HttpApiGroup.Constraint,
>(
  api: HttpApi.HttpApi<ApiId, Groups>
) =>
  HttpApiClient.makeWith(api, {
    baseUrl: "https://example.test",
    httpClient: HttpClient.make(() =>
      Effect.die(
        new Error("Key preparation tests must not execute HTTP requests")
      )
    ),
  });
