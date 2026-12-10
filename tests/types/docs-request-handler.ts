// fallow-ignore-file unused-export
import { QueryClient } from "@tanstack/query-core";
import {
  createContractHydrationRegistry,
  createHttpApiQueryUtils,
  dehydrateQueries,
} from "@ueberbrot/effect-api-query";
import { Effect, Layer, Redacted } from "effect";
import { FetchHttpClient, HttpStatus } from "effect/http";
import { HttpApiMiddleware } from "effect/http-api";

import { AccountApi, Auth } from "./docs-account-contract.ts";

const registry = createContractHydrationRegistry(AccountApi);

export const renderAccount = async (request: Request) => {
  const token = readSessionToken(request);
  if (token === undefined) {
    return new Response(null, {
      status: HttpStatus.fromLiteral("Unauthorized"),
    });
  }
  await using http = createHttpApiQueryUtils(AccountApi, {
    baseUrl: "http://localhost:3000",
    layer: Layer.merge(
      FetchHttpClient.layer,
      HttpApiMiddleware.layerClientSecurity(
        Auth,
        "bearer",
        Effect.succeed(Redacted.make(token))
      )
    ),
  });
  const queryClient = new QueryClient();
  await queryClient.prefetchQuery(http.me.get.queryOptions());
  return Response.json(await dehydrateQueries(queryClient, registry));
};

declare const readSessionToken: (request: Request) => string | undefined;
