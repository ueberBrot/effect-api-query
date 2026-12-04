import { QueryClient } from "@tanstack/react-query";
import {
  createContractHydrationRegistry,
  createHttpApiQueryUtils,
} from "@ueberbrot/effect-api-query";
import { FetchHttpClient } from "effect/http";

import { AppApi } from "./docs-readme-http-contract.ts";

export const http = createHttpApiQueryUtils(AppApi, {
  baseUrl: "http://localhost:3000",
  layer: FetchHttpClient.layer,
});

export const registry = createContractHydrationRegistry(AppApi);

export const makeQueryClient = () =>
  new QueryClient({ defaultOptions: { queries: { staleTime: 60_000 } } });
