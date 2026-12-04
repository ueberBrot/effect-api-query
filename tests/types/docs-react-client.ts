import { QueryClient } from "@tanstack/react-query";
import { createHttpApiQueryUtils } from "@ueberbrot/effect-api-query";
import { FetchHttpClient } from "effect/http";

import { AppApi } from "./docs-readme-http-contract.ts";

export const http = createHttpApiQueryUtils(AppApi, {
  baseUrl: "http://localhost:3000",
  layer: FetchHttpClient.layer,
});

export const queryClient = new QueryClient();
