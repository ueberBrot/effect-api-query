import { QueryClient } from "@tanstack/query-core";
import * as Layer from "effect/Layer";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

import { createRpcQueryUtils, retryExecutionError } from "#effect-api-query";
import { fetchStreamSnapshot } from "#effect-api-query/advanced";

import { socketGroup } from "./socket-client.ts";

export const readSocketSnapshot = async (url: string) => {
  await using rpc = createRpcQueryUtils(socketGroup, {
    layer: RpcClient.layerProtocolSocket().pipe(
      Layer.provide([RpcSerialization.layerJson, Socket.layerWebSocket(url)]),
      Layer.provide(Socket.layerWebSocketConstructorGlobal)
    ),
  });

  const queryClient = new QueryClient();

  const reads = await Promise.all([
    queryClient.query(rpc.values.read.queryOptions({ input: { id: 1 } })),
    queryClient.query(rpc.values.read.queryOptions({ input: { id: 2 } })),
  ]);

  const input = { channel: "clock" };

  const history = await fetchStreamSnapshot(
    queryClient,
    rpc.values.watch.streamedOptions({ input, maxChunks: 20 }),
    { timeoutMs: 5000 }
  );

  const live = rpc.values.watch.liveOptions({
    input,
    retry: retryExecutionError({ maxRetries: Number.POSITIVE_INFINITY }),
    retryDelay: 1000,
  });

  const latest = await fetchStreamSnapshot(queryClient, live, {
    timeoutMs: 5000,
  });

  return { reads, history, latest };
};
