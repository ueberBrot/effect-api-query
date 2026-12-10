import type { HttpApi } from "effect/http-api";

export interface HttpContractEndpoint {
  readonly group: HttpApi.Top["groups"][string];
  readonly endpoint: HttpApi.Top["groups"][string]["endpoints"][string];
  readonly path: readonly string[];
}

export const httpKeyNamespace = (api: HttpApi.Top): readonly string[] =>
  Object.freeze(["http", api.identifier]);

export const httpContractEndpoints = (
  api: HttpApi.Top
): readonly HttpContractEndpoint[] =>
  Object.values(api.groups).flatMap((group) =>
    Object.values(group.endpoints).map((endpoint) => ({
      group,
      endpoint,
      path: group.topLevel
        ? [endpoint.identifier]
        : [group.identifier, endpoint.identifier],
    }))
  );
