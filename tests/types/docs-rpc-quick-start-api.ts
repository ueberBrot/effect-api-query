import { QueryClient } from "@tanstack/react-query";
import {
  createRpcQueryUtils,
  retryExecutionError,
} from "@ueberbrot/effect-api-query";
import { Layer } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";

import { AppRpcs } from "./docs-rpc-quick-start-contract.ts";

const protocol = RpcClient.layerProtocolHttp({
  url: "http://localhost:3000/rpc",
}).pipe(
  Layer.updateService(HttpClient.HttpClient, HttpClient.filterStatusOk),
  Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer])
);

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: retryExecutionError() } },
});

export const rpc = createRpcQueryUtils(AppRpcs, { layer: protocol });
