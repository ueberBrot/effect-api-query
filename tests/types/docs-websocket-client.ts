import { createRpcQueryUtils } from "@ueberbrot/effect-api-query";
import { Layer } from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";

import { AppRpcs } from "./docs-rpc-quick-start-contract.ts";

const protocol = RpcClient.layerProtocolSocket().pipe(
  Layer.provide([
    RpcSerialization.layerJson,
    Socket.layerWebSocket("ws://localhost:3000/rpc"),
  ]),
  Layer.provide(Socket.layerWebSocketConstructorGlobal)
);

export const rpc = createRpcQueryUtils(AppRpcs, { layer: protocol });
