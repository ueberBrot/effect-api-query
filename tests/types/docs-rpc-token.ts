import { createRpcQueryUtils } from "@ueberbrot/effect-api-query";
import { Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";

import { AppRpcs } from "./docs-rpc-quick-start-contract.ts";

const withToken = HttpClient.mapRequest((request) => {
  const token = sessionStorage.getItem("token");
  return token === null
    ? request
    : HttpClientRequest.bearerToken(request, token);
});

const protocol = RpcClient.layerProtocolHttp({
  url: "http://localhost:3000/rpc",
  transformClient: withToken,
}).pipe(
  Layer.updateService(HttpClient.HttpClient, HttpClient.filterStatusOk),
  Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer])
);

export const rpc = createRpcQueryUtils(AppRpcs, { layer: protocol });
