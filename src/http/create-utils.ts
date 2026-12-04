import { Context, Effect, Option } from "effect";
import type { Layer } from "effect";
import { HttpClient } from "effect/http";
import { HttpApi, HttpApiClient } from "effect/http-api";

import type { CheckedConfiguration } from "../core/configure-utils";
import { ownClient, provideLayerContext } from "../core/owned-client";
import type { ClientSource } from "../core/owned-client";
import type {
  KeyPrefix,
  OptionalKeyPrefix,
  OwnedUtils,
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
): OwnedUtils<
  HttpApiQueryUtils<Api, readonly [], HttpApiClient.ForApi<Api, LayerError>>
>;
export function createHttpApiQueryUtils<
  const Api extends HttpApi.Constraint,
  const Prefix extends KeyPrefix,
  LayerError = never,
>(
  api: Api,
  options: CreateHttpApiQueryUtilsLayerOptions<Api, Prefix, LayerError>
): OwnedUtils<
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
  let source: ClientSource = { _tag: "Ready", client: options.client };
  // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion, typescript/no-unsafe-type-assertion, typescript/consistent-type-assertions -- The public overloads require a runtime for every service the client Effects need.
  let runtime = options.runtime as RuntimeInput<unknown> | undefined;
  let dispose: (() => Promise<void>) | undefined;
  if (options.layer !== undefined) {
    if (options.client !== undefined || options.runtime !== undefined) {
      throw new TypeError(
        "Pass either a layer or a ready client with its runtime, not both"
      );
    }
    const { baseUrl, transformResponse } = options;
    const owned = ownClient(
      // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
      options.layer,
      (context) =>
        Option.match(Context.getOption(context, HttpClient.HttpClient), {
          onNone: () =>
            Effect.die(
              new EffectHttpApiQueryConfigError(
                "InvalidHttpClient",
                "The layer must provide HttpClient.HttpClient",
                { apiId: api.identifier }
              )
            ),
          onSome: (httpClient) =>
            provideLayerContext(
              HttpApiClient.makeWith(api, {
                httpClient: options.transformClient?.(httpClient) ?? httpClient,
                baseUrl,
                transformResponse,
              }),
              context
            ),
        }),
      () =>
        new EffectHttpApiQueryConfigError(
          "UtilsDisposed",
          "The HTTP utility tree was disposed",
          { apiId: api.identifier }
        )
    );
    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
    source = { _tag: "Owned", acquire: owned.acquire };
    runtime = undefined;
    ({ dispose } = owned);
  }
  const { operations, errors, keyEncoders } = compileHttpOperations(
    api,
    source,
    options.keyEncoders
  );
  return createUtilityTree(operations, {
    prefixOptions: options,
    keyNamespace: ["http", api.identifier],
    keyEncoders,
    runtime,
    errors,
    dispose,
  });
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
