import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

import {
  configureUtils,
  createRpcQueryUtils,
  createHttpApiQueryUtils,
  EffectRpcQueryConfigError,
  EffectHttpApiQueryConfigError,
  skipToken,
} from "#effect-api-query";

import { makeUnusedRpcClient, watchGroup } from "./effect-rpc";
import { makeUnusedHttpClient } from "./http-client";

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

export const inputlessStreams = createRpcQueryUtils(watchGroup, {
  client: makeUnusedRpcClient(watchGroup),
  keyPrefix: ["inputless"],
});

export const defaults = {
  live: { coalesceMs: 20 },
  streamed: { maxChunks: 2, publicationBatchSize: 2 },
} as const;

export const makeConfiguredRpc = () => configureUtils(rpc, defaults);

export const defaultMaxEventSize = 10 * 1024 * 1024;

const api = HttpApi.make("policies").add(
  HttpApiGroup.make("events", { topLevel: true }).add(
    HttpApiEndpoint.get("watch", "/watch", {
      query: Input,
      success: HttpApiSchema.StreamSse({ data: Schema.Int }),
    })
  )
);

export const http = createHttpApiQueryUtils(api, {
  client: Effect.runSync(makeUnusedHttpClient(api)),
});

export const policyOutcome = (prepare: () => object) => {
  try {
    prepare();

    return "accepted";
  } catch (error) {
    if (error instanceof EffectRpcQueryConfigError) {
      return `${error.code} for ${error.rpcTag}`;
    }

    if (error instanceof EffectHttpApiQueryConfigError) {
      return `${error.code} for ${error.endpoint}`;
    }

    if (error instanceof RangeError) {
      return error.message.split(" ")[0];
    }

    throw error;
  }
};

export const rejectionsOf = (value: number) => {
  const rpcBase = { input: { channel: "news" } } as const;
  const httpBase = { input: { query: { channel: "news" } } } as const;
  const skipped = { input: skipToken } as const;
  const all = { maxChunks: "unbounded" } as const;
  const { liveKey, liveOptions, streamedKey, streamedOptions } = rpc.watch;
  const request = http.watch;

  return {
    maxEventSize: [
      () =>
        request.liveKey({ ...httpBase, sseOptions: { maxEventSize: value } }),
      () =>
        request.streamedOptions({
          ...skipped,
          ...all,
          sseOptions: { maxEventSize: value },
        }),
    ].map(policyOutcome),
    maxChunks: [
      () => streamedKey({ ...rpcBase, maxChunks: value }),
      () => streamedOptions({ ...rpcBase, maxChunks: value }),
      () => streamedOptions({ ...skipped, maxChunks: value }),
      () => request.streamedKey({ ...httpBase, maxChunks: value }),
      () => request.streamedOptions({ ...httpBase, maxChunks: value }),
      () => request.streamedOptions({ ...skipped, maxChunks: value }),
    ].map(policyOutcome),
    publicationBatchSize: [
      () => streamedKey({ ...rpcBase, ...all, publicationBatchSize: value }),
      () =>
        streamedOptions({ ...rpcBase, ...all, publicationBatchSize: value }),
    ].map(policyOutcome),
    publicationMaxWaitMs: [
      () => streamedKey({ ...rpcBase, ...all, publicationMaxWaitMs: value }),
      () =>
        streamedOptions({ ...rpcBase, ...all, publicationMaxWaitMs: value }),
    ].map(policyOutcome),
    coalesceMs: [
      () => liveKey({ ...rpcBase, coalesceMs: value }),
      () => liveOptions({ ...rpcBase, coalesceMs: value }),
    ].map(policyOutcome),
  };
};

const twice = (accepted: boolean, name: string) =>
  Array.from({ length: 2 }, () => (accepted ? "accepted" : name));

export const expectedRejections = (value: number) => {
  const isSize = Number.isSafeInteger(value) && value > 0;
  const isDelay = isSize && value <= 2_147_483_647;

  return {
    maxEventSize: twice(isSize, "InvalidMaxEventSize for watch"),
    maxChunks: Array.from({ length: 6 }, () =>
      isSize ? "accepted" : "InvalidMaxChunks for watch"
    ),
    publicationBatchSize: twice(isSize, "publicationBatchSize"),
    publicationMaxWaitMs: twice(isDelay, "publicationMaxWaitMs"),
    coalesceMs: twice(isDelay, "coalesceMs"),
  };
};
