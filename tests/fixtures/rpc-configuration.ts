import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Schema from "effect/Schema";

import { createRpcQueryUtils } from "#effect-api-query";

import { makeUnusedRpcClient } from "./effect-rpc";

export const invalidSegments = [
  "",
  "__proto__",
  "call",
  "constructor",
  "effect",
  "infiniteKey",
  "infiniteOptions",
  "key",
  "liveKey",
  "liveOptions",
  "metadataKey",
  "metadataOptions",
  "mutationKey",
  "mutationOptions",
  "prototype",
  "queryFilter",
  "queryKey",
  "queryOptions",
  "streamedKey",
  "streamedOptions",
  "toStream",
];

export const tagContract = (tags: readonly string[]) =>
  RpcGroup.make(...tags.map((tag) => Rpc.make(tag, { success: Schema.Void })));

export const configureTags = (tags: readonly string[]) => () => {
  const tagGroup = tagContract(tags);

  return createRpcQueryUtils(tagGroup, {
    client: makeUnusedRpcClient(tagGroup),
    keyPrefix: ["app"],
  });
};

export const duplicateRequestGroup = () => {
  const First = Rpc.make("duplicates.read", {
    success: Schema.Literal("first"),
  });

  const Duplicate = Rpc.make("duplicates.read", {
    success: Schema.Literal("second"),
  });

  const duplicateGroup = RpcGroup.make(First);
  const { requests } = duplicateGroup;

  if (!Predicate.isMap(requests)) {
    throw new TypeError("Expected a mutable RPC request map");
  }

  requests.set("duplicate-map-key", Duplicate);

  return duplicateGroup;
};

const Secret = Rpc.make("secrets.read", {
  payload: { secret: Schema.Redacted(Schema.String) },
  success: Schema.String,
});

export const redactedGroup = RpcGroup.make(Secret);

export const unusedLayer = RpcClient.layerProtocolHttp({
  url: "http://test.local/rpc",
}).pipe(Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer]));
