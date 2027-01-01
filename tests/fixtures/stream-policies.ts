import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

import { configureUtils, createRpcQueryUtils } from "#effect-api-query";

import { makeUnusedRpcClient } from "./effect-rpc";

export const Input = Schema.Struct({
  channel: Schema.Literals(["news", "audit"]),
  locale: Schema.optionalKey(Schema.Literal("en")),
});

const group = RpcGroup.make(
  Rpc.make("watch", {
    payload: Input,
    success: Schema.Int,
    stream: true,
  })
);

export const rpc = createRpcQueryUtils(group, {
  client: makeUnusedRpcClient(group),
});

export const defaults = {
  live: { coalesceMs: 20 },
  streamed: { maxChunks: 2, publicationBatchSize: 2 },
  decoder: { sseOptions: { maxEventSize: 128 } },
} as const;

export const configuredRpc = configureUtils(rpc, {
  live: defaults.live,
  streamed: defaults.streamed,
});
