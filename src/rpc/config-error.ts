/** Stable codes for invalid RPC utility configuration. */
export type EffectRpcQueryConfigErrorCode =
  | "InvalidMaxChunks"
  | "InvalidRefetchMode"
  | "InvalidKeyPrefix"
  | "InvalidRpcClient"
  | "InvalidRpcPath"
  | "RpcPathCollision"
  | "MissingKeyEncoder"
  | "UnknownKeyEncoder"
  | "UnsupportedQueryHash"
  | "UtilsDisposed";

/** Identifies the failed configuration entry and retains any underlying failure. */
export interface EffectRpcQueryConfigErrorOptions {
  /** The underlying failure, when one exists. */
  readonly cause?: unknown;

  /** The existing projected path associated with a collision. */
  readonly path?: string;

  /** The RPC or encoder tag associated with the invalid configuration. */
  readonly rpcTag?: string;
}

/** Reports invalid factory, builder, or stream cache configuration. */
export class EffectRpcQueryConfigError extends Error {
  /** Identifies this error without relying on `instanceof`. */
  readonly _tag = "EffectRpcQueryConfigError";

  /** A stable, machine-readable description of the failure. */
  readonly code: EffectRpcQueryConfigErrorCode;

  /** The underlying failure, when one exists. */
  override readonly cause?: unknown;

  /** The existing projected path associated with a collision. */
  readonly path: string | undefined;

  /** The RPC or encoder tag associated with the invalid configuration. */
  readonly rpcTag: string | undefined;

  constructor(
    code: EffectRpcQueryConfigErrorCode,
    message: string,
    options: EffectRpcQueryConfigErrorOptions = {}
  ) {
    super(
      message,
      options.cause === undefined ? undefined : { cause: options.cause }
    );
    this.name = "EffectRpcQueryConfigError";
    this.code = code;
    this.cause = options.cause;
    this.path = options.path;
    this.rpcTag = options.rpcTag;
  }
}
