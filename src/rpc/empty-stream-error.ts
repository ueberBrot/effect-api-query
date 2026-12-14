/** Reports a live RPC stream that completed before emitting its first value. */
export class EffectRpcQueryEmptyStreamError extends Error {
  /** Identifies this error without relying on `instanceof`. */
  readonly _tag = "EffectRpcQueryEmptyStreamError";

  /** The streaming RPC that completed empty. */
  readonly rpcTag: string;

  constructor(rpcTag: string) {
    super(`RPC ${rpcTag} live stream completed without a value`);
    this.name = "EffectRpcQueryEmptyStreamError";
    this.rpcTag = rpcTag;
  }
}
