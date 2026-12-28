import { createRpcQueryUtils } from "@ueberbrot/effect-api-query";
import { Layer, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { Rpc, RpcClient, RpcGroup, RpcSerialization } from "effect/rpc";

const FeedRpcs = RpcGroup.make(
  Rpc.make("diagnostics.stream", { success: Schema.String, stream: true })
);

const protocol = RpcClient.layerProtocolHttp({
  url: "http://localhost:3000/rpc",
}).pipe(Layer.provide([RpcSerialization.layerNdjson, FetchHttpClient.layer]));

const rpc = createRpcQueryUtils(FeedRpcs, { layer: protocol });

void rpc.diagnostics.stream.streamedOptions({ maxChunks: 100 });
