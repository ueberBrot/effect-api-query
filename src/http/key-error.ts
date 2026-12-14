import type { HttpApiEndpointIdentity } from "./errors";

/** Stable codes for synchronous HTTP key failures. */
export type EffectHttpApiQueryKeyErrorCode =
  | "RequestEncodingFailed"
  | "KeyEncoderFailed"
  | "InvalidKeyValue";

/** Reports synchronous request encoding and key canonicalization failures. */
export class EffectHttpApiQueryKeyError
  extends Error
  implements HttpApiEndpointIdentity
{
  readonly _tag = "EffectHttpApiQueryKeyError";
  readonly code: EffectHttpApiQueryKeyErrorCode;
  readonly apiId: string;
  readonly groupId: string;
  readonly endpoint: string;
  readonly method: string;
  override readonly cause?: unknown;

  constructor(
    code: EffectHttpApiQueryKeyErrorCode,
    identity: HttpApiEndpointIdentity,
    message: string,
    cause?: unknown
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "EffectHttpApiQueryKeyError";
    this.code = code;
    this.apiId = identity.apiId;
    this.groupId = identity.groupId;
    this.endpoint = identity.endpoint;
    this.method = identity.method;
    this.cause = cause;
  }
}
