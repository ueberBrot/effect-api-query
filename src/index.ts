/** Query Core's exact runtime sentinel for disabling queries that require input. */
export { skipToken } from "@tanstack/query-core";

/** Creates the public RPC utility tree. @api public */
export { createRpcQueryUtils } from "./rpc/create-utils";
export { defineRpcPolicy } from "./rpc/create-utils";
/** Creates the public HTTP utility tree. @api public */
export { createHttpApiQueryUtils } from "./http/create-utils";
export { defineHttpApiPolicy } from "./http/create-utils";
export type {
  MutationPolicy,
  MutationPolicyOptions,
  QueryPolicy,
} from "./core/policy";
export type { MutationInterceptor, QueryInterceptor } from "./core/interceptor";
export { HydrationCodecError } from "./core/hydration";
export type {
  HydrationCodec,
  HydrationCodecErrorCode,
  HydrationRegistry,
  HydrationRegistryEntry,
} from "./core/hydration";
export { createContractHydrationRegistry } from "./core/contract-hydration";
export { dehydrateQueries, hydrateQueries } from "./core/hydration-snapshot";
export type {
  HttpContractHydrationOptions,
  HttpContractHydrationViews,
  HttpMetadataHydrationConfig,
  RpcContractHydrationOptions,
  RpcContractHydrationViews,
} from "./core/contract-hydration-types";
export type {
  InferDeclaredError,
  InferInput,
  InferMutationData,
  InferMutationError,
  InferQueryData,
  InferQueryError,
} from "./core/inference";
export {
  EffectHttpApiQueryConfigError,
  EffectHttpApiQueryEmptyStreamError,
  EffectHttpApiQueryError,
  EffectHttpApiQueryKeyError,
  isEffectHttpApiQueryError,
} from "./http/errors";
export type {
  EffectHttpApiQueryConfigErrorCode,
  EffectHttpApiQueryKeyErrorCode,
} from "./http/errors";
export type {
  CreateHttpApiQueryUtilsLayerOptions,
  CreateHttpApiQueryUtilsOptions,
  HttpApiLayerClientOptions,
  HttpApiKeyEncoder,
  HttpApiQueryUtils,
} from "./http/types";
/** Errors raised by the public runtime API and guards for execution errors. @api public */
export {
  EffectRpcQueryConfigError,
  EffectRpcQueryEmptyStreamError,
  EffectRpcQueryError,
  EffectRpcQueryKeyError,
  isEffectRpcQueryError,
} from "./rpc/errors";
/** Stable error metadata exposed to downstream consumers. @api public */
export type {
  EffectRpcQueryConfigErrorCode,
  EffectRpcQueryKeyErrorCode,
} from "./rpc/errors";
export type {
  DisposeOptions,
  JsonValue,
  KeyPrefix,
  OptionalKeyPrefix,
  LayerOwnedUtils,
  QueryData,
  RunPromiseExit,
  RuntimeInput,
} from "./core/types";
/** Types for annotating generated utilities and custom adapters. @api public */
export type {
  CreateRpcQueryUtilsLayerOptions,
  CreateRpcQueryUtilsOptions,
  KeyEncoder,
  RpcLayerClientOptions,
  ReadyRpcClient,
  RpcQueryUtils,
  RpcServiceSource,
  StreamingRpcOptions,
  UnaryRpcOptions,
} from "./rpc/types";

/** The type of Query Core's exact skip sentinel. @api public */
export type { SkipToken } from "@tanstack/query-core";

export { configureUtils } from "./core/configure-utils";
export type {
  ConfiguredUtils,
  UtilsConfiguration,
} from "./core/configure-utils";
export {
  findDeclaredError,
  getDeclaredError,
  getExecutionCause,
  isEffectApiQueryError,
  isRetryableFailure,
  matchDeclaredError,
  retryExecutionError,
} from "./core/declared-error";
export type { RetryExecutionErrorOptions } from "./core/declared-error";
export type { PreparedInput } from "./core/prepared-input";
