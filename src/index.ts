/** Query Core's exact runtime sentinel for disabling queries that require input. */
export { skipToken } from "@tanstack/query-core";

/** Creates the public RPC utility tree. @api public */
export { createRpcQueryUtils } from "./rpc/create-utils";

/** Creates the public HTTP utility tree. @api public */
export { createHttpApiQueryUtils } from "./http/create-utils";

/** Makes the HTTP client of a Layer follow `Retry-After`. @api public */
export { withRetryAfter } from "./http/retry-after";

export type { RetryAfterOptions } from "./http/retry-after";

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

export { EffectHttpApiQueryConfigError } from "./http/config-error";

export { EffectHttpApiQueryEmptyStreamError } from "./http/empty-stream-error";

export {
  EffectHttpApiQueryError,
  isEffectHttpApiQueryError,
} from "./http/errors";

export { EffectHttpApiQueryKeyError } from "./http/key-error";

export type { EffectHttpApiQueryConfigErrorCode } from "./http/config-error";

export type { EffectHttpApiQueryKeyErrorCode } from "./http/key-error";

export type {
  CreateHttpApiQueryUtilsLayerOptions,
  CreateHttpApiQueryUtilsOptions,
  HttpApiLayerClientOptions,
  HttpApiKeyEncoder,
  HttpApiQueryUtils,
  HttpOperationTypes,
  HttpStreamOperationTypes,
} from "./http/types";

/** Errors raised by the public runtime API and guards for execution errors. @api public */
export { EffectRpcQueryConfigError } from "./rpc/config-error";

export { EffectRpcQueryEmptyStreamError } from "./rpc/empty-stream-error";

export { EffectRpcQueryError, isEffectRpcQueryError } from "./rpc/errors";

export { EffectRpcQueryKeyError } from "./rpc/key-error";

/** Stable error metadata exposed to downstream consumers. @api public */
export type { EffectRpcQueryConfigErrorCode } from "./rpc/config-error";

export type { EffectRpcQueryKeyErrorCode } from "./rpc/key-error";

export type {
  DisposeOptions,
  JsonValue,
  KeyPrefix,
  OptionalKeyPrefix,
  LayerOwnedUtils,
  QueryData,
  RunPromiseExit,
  RuntimeInput,
  ServiceSource as RpcServiceSource,
} from "./core/types";

/** Types for annotating generated utilities and custom adapters. @api public */
export type {
  CreateRpcQueryUtilsLayerOptions,
  CreateRpcQueryUtilsOptions,
  KeyEncoder,
  RpcLayerClientOptions,
  ReadyRpcClient,
  RpcQueryUtils,
  RpcOperationTypes,
  RpcStreamOperationTypes,
  StreamingRpcOptions,
  UnaryRpcOptions,
} from "./rpc/types";

/** The type of Query Core's exact skip sentinel. @api public */
export type { SkipToken } from "@tanstack/query-core";

export { configureUtils } from "./core/configure-utils";

export type {
  InvalidationTarget,
  MutationInvalidation,
} from "./core/mutation-invalidation";

export type {
  ConfiguredUtils,
  UtilsConfiguration,
} from "./core/configure-utils";

export {
  getDeclaredError,
  getExecutionCause,
  isEffectApiQueryError,
  isRetryableFailure,
  retryExecutionError,
} from "./core/declared-error";

export type { RetryExecutionErrorOptions } from "./core/declared-error";

export type { PreparedInput } from "./core/prepared-input";

export type {
  MetadataLeaf,
  MutationLeaf,
  QueryLeaf,
  StreamLeaf,
} from "./core/leaf-types";
