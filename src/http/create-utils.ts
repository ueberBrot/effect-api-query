import { Predicate } from "effect";
import type { Layer } from "effect";
import { HttpClient } from "effect/http";
import { HttpApi, HttpApiClient } from "effect/http-api";

import { makeClientSource, provideLayerContext } from "../core/client-source";
import type { CheckedConfiguration } from "../core/configure-utils";
import { httpKeyNamespace } from "../core/key-layout";
import type {
  KeyPrefix,
  OptionalKeyPrefix,
  LayerOwnedUtils,
  RuntimeInput,
} from "../core/types";
import { createUtilityTree } from "../core/utility-tree";
import { EffectHttpApiQueryConfigError } from "./errors";
import { compileHttpOperations } from "./operation";
import type {
  CreateHttpApiQueryUtilsLayerOptions,
  CreateHttpApiQueryUtilsOptions,
  HttpApiLayerClientOptions,
  HttpApiQueryUtils,
} from "./types";

/**
 * Derives a frozen TanStack Query utility tree with lazy-memoized leaves from an Effect HttpApi contract.
 *
 * Pass a `layer` to let the tree build its client on first use and release it with `dispose`.
 * Pass a ready client to keep ownership of the client, transport, and runtime lifecycle.
 *
 * @throws {@link EffectHttpApiQueryConfigError} if the prefix, paths, or encoders are invalid.
 */
export function createHttpApiQueryUtils<
  const Api extends HttpApi.Constraint,
  LayerError = never,
>(
  api: Api,
  options: CreateHttpApiQueryUtilsLayerOptions<Api, readonly [], LayerError>
): LayerOwnedUtils<
  HttpApiQueryUtils<Api, readonly [], HttpApiClient.ForApi<Api, LayerError>>
>;
export function createHttpApiQueryUtils<
  const Api extends HttpApi.Constraint,
  const Prefix extends KeyPrefix,
  LayerError = never,
>(
  api: Api,
  options: CreateHttpApiQueryUtilsLayerOptions<Api, Prefix, LayerError>
): LayerOwnedUtils<
  HttpApiQueryUtils<Api, Prefix, HttpApiClient.ForApi<Api, LayerError>>
>;
export function createHttpApiQueryUtils<
  const Api extends HttpApi.Constraint,
  Client extends HttpApiClient.ForApi<Api, unknown, unknown>,
>(
  api: Api,
  options: CreateHttpApiQueryUtilsOptions<Api, readonly [], Client>
): HttpApiQueryUtils<Api, readonly [], Client>;
export function createHttpApiQueryUtils<
  const Api extends HttpApi.Constraint,
  const Prefix extends KeyPrefix,
  Client extends HttpApiClient.ForApi<Api, unknown, unknown>,
>(
  api: Api,
  options: CreateHttpApiQueryUtilsOptions<Api, Prefix, Client>
): HttpApiQueryUtils<Api, Prefix, Client>;
export function createHttpApiQueryUtils(
  api: HttpApi.Constraint,
  options: HttpApiLayerClientOptions & {
    readonly client?: object | undefined;
    readonly layer?: Layer.Layer<never, unknown> | undefined;
    readonly keyPrefix?: OptionalKeyPrefix | undefined;
    readonly keyEncoders?: object | undefined;
    readonly runtime?: RuntimeInput | undefined;
  }
): object {
  if (!HttpApi.isHttpApi(api)) {
    throw new TypeError("Expected an Effect HttpApi declaration");
  }
  const { baseUrl, transformResponse } = options;
  const source = makeClientSource(options, {
    service: HttpClient.HttpClient,
    make: (httpClient, context) =>
      provideLayerContext(
        HttpApiClient.makeWith(api, {
          httpClient: options.transformClient?.(httpClient) ?? httpClient,
          baseUrl,
          transformResponse,
        }),
        context
      ),
    missingService: () =>
      new EffectHttpApiQueryConfigError(
        "InvalidHttpClient",
        "The layer must provide HttpClient.HttpClient",
        { apiId: api.identifier }
      ),
    disposed: () =>
      new EffectHttpApiQueryConfigError(
        "UtilsDisposed",
        "The HTTP utility tree was disposed",
        { apiId: api.identifier }
      ),
    checkClient: (client) => {
      if (!Predicate.isObject(client)) {
        throw new EffectHttpApiQueryConfigError(
          "InvalidHttpClient",
          "HTTP client must be a ready HttpApiClient",
          { apiId: api.identifier }
        );
      }
    },
  });
  const { operations, errors, keyEncoders, checkClient } =
    compileHttpOperations(api, source, options.keyEncoders);
  const tree = createUtilityTree(operations, {
    prefixOptions: options,
    keyNamespace: httpKeyNamespace(api.identifier),
    keyEncoders,
    source,
    errors,
  });
  if (options.layer === undefined) {
    checkClient(options.client);
  }
  return tree;
}

/** Checks a reusable policy map against an HTTP API without acquiring a client. */
export function defineHttpApiPolicy<
  const Api extends HttpApi.Constraint,
  const Configuration extends object,
>(
  api: Api,
  configuration: CheckedConfiguration<HttpApiQueryUtils<Api>, Configuration>
): Configuration;

export function defineHttpApiPolicy<
  const Api extends HttpApi.Constraint,
  const Prefix extends KeyPrefix,
  const Configuration extends object,
>(
  api: Api,
  configuration: CheckedConfiguration<
    HttpApiQueryUtils<Api, Prefix>,
    Configuration
  >,
  options: { readonly keyPrefix: Prefix }
): Configuration;

export function defineHttpApiPolicy<const Configuration extends object>(
  _api: HttpApi.Constraint,
  configuration: Configuration,
  _options?: { readonly keyPrefix: KeyPrefix }
): Configuration {
  return configuration;
}
