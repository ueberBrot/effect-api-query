import type * as Cause from "effect/Cause";

/** The operation that executed an RPC. */
export type RpcOperation =
  | "call"
  | "infinite"
  | "live"
  | "mutation"
  | "query"
  | "streamed";

/**
 * Wraps a failed RPC Exit while preserving its complete Effect Cause.
 *
 * Runner rejections pass through unchanged; this class wraps failed Exits.
 */
export class EffectRpcQueryError<E> extends Error {
  /** Identifies this error without relying on `instanceof`. */
  readonly _tag = "EffectRpcQueryError";

  /** The literal tag of the RPC that failed. */
  readonly rpcTag: string;

  /** The operation that ran the RPC. */
  readonly operation: RpcOperation;

  /** The original Cause returned by the Effect runner. */
  override readonly cause: Cause.Cause<E>;

  constructor(rpcTag: string, operation: RpcOperation, cause: Cause.Cause<E>) {
    super(`RPC ${rpcTag} ${operation} failed`, { cause });
    this.name = "EffectRpcQueryError";
    this.rpcTag = rpcTag;
    this.operation = operation;
    this.cause = cause;
  }
}

/** Returns whether a value is an RPC execution error from this JavaScript realm. */
export const isEffectRpcQueryError = (
  value: unknown
): value is EffectRpcQueryError<unknown> =>
  value instanceof EffectRpcQueryError;
