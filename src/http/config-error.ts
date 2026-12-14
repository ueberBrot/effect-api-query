/** Stable codes for invalid HTTP utility configuration. */
export type EffectHttpApiQueryConfigErrorCode =
  | "InvalidKeyPrefix"
  | "InvalidHttpClient"
  | "InvalidEndpointPath"
  | "EndpointPathCollision"
  | "MissingKeyEncoder"
  | "UnknownKeyEncoder"
  | "UnsupportedEndpointMetadata"
  | "UnsupportedQueryHash"
  | "InvalidMaxChunks"
  | "InvalidRefetchMode"
  | "InvalidMaxEventSize"
  | "InvalidSseOptions"
  | "UtilsDisposed";

/** Reports invalid factory, builder, or stream cache configuration. */
export class EffectHttpApiQueryConfigError extends Error {
  readonly _tag = "EffectHttpApiQueryConfigError";
  readonly code: EffectHttpApiQueryConfigErrorCode;
  readonly apiId: string;
  readonly groupId: string | undefined;
  readonly endpoint: string | undefined;
  readonly method: string | undefined;
  readonly path: readonly string[] | undefined;
  override readonly cause?: unknown;

  constructor(
    code: EffectHttpApiQueryConfigErrorCode,
    message: string,
    options: {
      readonly apiId: string;
      readonly groupId?: string;
      readonly endpoint?: string;
      readonly method?: string;
      readonly path?: readonly string[];
      readonly cause?: unknown;
    }
  ) {
    super(
      message,
      options.cause === undefined ? undefined : { cause: options.cause }
    );
    this.name = "EffectHttpApiQueryConfigError";
    this.code = code;
    this.apiId = options.apiId;
    this.groupId = options.groupId;
    this.endpoint = options.endpoint;
    this.method = options.method;
    this.path = options.path;
    this.cause = options.cause;
  }
}
