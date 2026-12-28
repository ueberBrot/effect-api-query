import { createHttpApiQueryUtils } from "@ueberbrot/effect-api-query";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { AppApi } from "./docs-http-quick-start-contract.ts";

const withToken = HttpClient.mapRequest((request) => {
  const token = sessionStorage.getItem("token");
  return token === null
    ? request
    : HttpClientRequest.bearerToken(request, token);
});

export const http = createHttpApiQueryUtils(AppApi, {
  baseUrl: "http://localhost:3000",
  layer: FetchHttpClient.layer,
  transformClient: withToken,
});
