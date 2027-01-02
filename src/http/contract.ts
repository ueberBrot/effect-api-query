import type * as HttpApi from "effect/http-api/HttpApi";

import type { OperationPath } from "../core/operation";

export interface HttpContractEndpoint {
  readonly group: HttpApi.Top["groups"][string];
  readonly endpoint: HttpApi.Top["groups"][string]["endpoints"][string];
  readonly path: OperationPath;
}

export const httpContractEndpoints = (
  api: HttpApi.Top
): readonly HttpContractEndpoint[] =>
  Object.values(api.groups).flatMap((group) =>
    Object.values(group.endpoints).map((endpoint): HttpContractEndpoint => ({
      group,
      endpoint,
      path: group.topLevel
        ? [endpoint.identifier]
        : [group.identifier, endpoint.identifier],
    }))
  );
