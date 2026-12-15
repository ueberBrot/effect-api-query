import type * as Cause from "effect/Cause";

/** Safe identity shared by HTTP execution and key errors. */
export interface HttpApiEndpointIdentity {
  readonly apiId: string;
  readonly groupId: string;
  readonly endpoint: string;
  readonly method: string;
}

export type HttpApiOperation =
  | "call"
  | "query"
  | "infinite"
  | "mutation"
  | "metadata"
  | "streamed"
  | "live";

/** Preserves the complete failed Exit Cause with declaration-only metadata. */
export class EffectHttpApiQueryError<E>
  extends Error
  implements HttpApiEndpointIdentity
{
  readonly _tag = "EffectHttpApiQueryError";
  readonly apiId: string;
  readonly groupId: string;
  readonly endpoint: string;
  readonly method: string;
  readonly operation: HttpApiOperation;
  override readonly cause: Cause.Cause<E>;

  constructor(
    identity: HttpApiEndpointIdentity,
    operation: HttpApiOperation,
    cause: Cause.Cause<E>
  ) {
    super(
      `HTTP ${identity.method} ${identity.groupId}/${identity.endpoint} ${operation} failed`,
      {
        cause,
      }
    );
    this.name = "EffectHttpApiQueryError";
    this.apiId = identity.apiId;
    this.groupId = identity.groupId;
    this.endpoint = identity.endpoint;
    this.method = identity.method;
    this.operation = operation;
    this.cause = cause;
  }
}

/** Recognizes HTTP execution errors from this JavaScript realm. */
export const isEffectHttpApiQueryError = (
  value: unknown
): value is EffectHttpApiQueryError<unknown> =>
  value instanceof EffectHttpApiQueryError;
