import { QueryClient } from "@tanstack/react-query";
import {
  createHttpApiQueryUtils,
  retryExecutionError,
} from "@ueberbrot/effect-api-query";
import { FetchHttpClient } from "effect/http";

import { AppApi } from "./docs-http-quick-start-contract.ts";

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: retryExecutionError() } },
});

export const http = createHttpApiQueryUtils(AppApi, {
  baseUrl: "http://localhost:3000",
  layer: FetchHttpClient.layer,
});
