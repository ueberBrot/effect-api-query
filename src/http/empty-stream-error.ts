import type { HttpApiEndpointIdentity } from "./errors";

export class EffectHttpApiQueryEmptyStreamError
  extends Error
  implements HttpApiEndpointIdentity
{
  readonly _tag = "EffectHttpApiQueryEmptyStreamError";
  readonly apiId: string;
  readonly groupId: string;
  readonly endpoint: string;
  readonly method: string;
  readonly operation = "live";

  constructor(identity: HttpApiEndpointIdentity) {
    super(
      `HTTP ${identity.method} ${identity.groupId}/${identity.endpoint} live stream completed without a value`
    );
    this.name = "EffectHttpApiQueryEmptyStreamError";
    this.apiId = identity.apiId;
    this.groupId = identity.groupId;
    this.endpoint = identity.endpoint;
    this.method = identity.method;
  }
}
