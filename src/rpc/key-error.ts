/** Stable codes for synchronous query-key preparation failures. */
export type EffectRpcQueryKeyErrorCode =
  | "PayloadConstructionFailed"
  | "PayloadEncodingFailed"
  | "KeyEncoderFailed"
  | "InvalidKeyValue";

/** Reports synchronous payload construction, encoding, or canonicalization failures. */
export class EffectRpcQueryKeyError extends Error {
  /** Identifies this error without relying on `instanceof`. */
  readonly _tag = "EffectRpcQueryKeyError";

  /** A stable, machine-readable description of the failure. */
  readonly code: EffectRpcQueryKeyErrorCode;

  /** The RPC whose query key could not be prepared. */
  readonly rpcTag: string;

  /** The underlying failure, when one exists. */
  override readonly cause?: unknown;

  constructor(
    code: EffectRpcQueryKeyErrorCode,
    rpcTag: string,
    message: string,
    cause?: unknown
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "EffectRpcQueryKeyError";
    this.code = code;
    this.rpcTag = rpcTag;
    this.cause = cause;
  }
}
