import { types } from "node:util";

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Predicate from "effect/Predicate";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

import {
  configureUtils,
  createHttpApiQueryUtils,
  createRpcQueryUtils,
  skipToken,
} from "#effect-api-query";
import { acquireQueryOwner, prepareInput } from "#effect-api-query/advanced";

import { makeUnusedRpcClient } from "../fixtures/effect-rpc";
import { makeUnusedHttpClient } from "../fixtures/http-client";

const rpcContract = RpcGroup.make(
  Rpc.make("users.get", {
    payload: { id: Schema.Int },
    success: Schema.String,
  }),
  Rpc.make("users.pages", {
    payload: { cursor: Schema.Int },
    success: Schema.Array(Schema.String),
  }),
  Rpc.make("health.ping", {
    success: Schema.Void,
  }),
  Rpc.make("events.watch", {
    payload: { channel: Schema.String },
    success: Schema.String,
    stream: true,
  }),
  Rpc.make("events.audit.watch", {
    success: Schema.String,
    stream: true,
  })
);

const httpContract = HttpApi.make("lazyHttp")
  .add(
    HttpApiGroup.make("items")
      .add(
        HttpApiEndpoint.get("get", "/items/:id", {
          params: { id: Schema.String },
          success: Schema.Struct({ id: Schema.String }),
        })
      )
      .add(
        HttpApiEndpoint.get("list", "/items", {
          success: Schema.Array(Schema.String),
        })
      )
      .add(
        HttpApiEndpoint.get("stream", "/items/:id/stream", {
          params: { id: Schema.String },
          success: HttpApiSchema.StreamSse({ data: Schema.String }),
        })
      )
      .add(
        HttpApiEndpoint.get("globalStream", "/items/stream", {
          success: HttpApiSchema.StreamSse({ data: Schema.String }),
        })
      )
  )
  .add(
    HttpApiGroup.make("health", { topLevel: true }).add(
      HttpApiEndpoint.get("ping", "/ping", {
        success: Schema.String,
      })
    )
  );

const rpc = createRpcQueryUtils(rpcContract, {
  client: makeUnusedRpcClient(rpcContract),
});

const unusedHttpClient = Effect.runSync(makeUnusedHttpClient(httpContract));

const http = createHttpApiQueryUtils(httpContract, {
  client: unusedHttpClient,
});

const isLazyLeafProperty = (
  target: { readonly key: () => readonly unknown[] },
  key: string
): boolean => {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);

  if (descriptor?.enumerable !== true || descriptor.configurable !== false) {
    return false;
  }

  // oxlint-disable-next-line typescript/unbound-method
  return Predicate.isFunction(descriptor.get);
};

describe("unified { input, ... } *Key builders", () => {
  it.prop(
    "gives every buffered *Key builder the key of its *Options builder",
    {
      input: Schema.Struct({ id: Schema.Int }),
      params: Schema.Struct({ id: Schema.String }),
    },
    ({ input, params }) => {
      const { get, pages } = rpc.users;
      const { items } = http;
      const preparedUser = prepareInput(get, input);
      const preparedItem = prepareInput(items.get, { params });
      const inputless = { initialPageParam: 0, getNextPageParam: () => null };

      const pairs = [
        [get.queryKey({ input }), get.queryOptions({ input: preparedUser })],
        [get.queryKey({ input: preparedUser }), get.queryOptions({ input })],
        [
          pages.infiniteKey({ input: { cursor: input.id } }),
          pages.infiniteOptions({
            ...inputless,
            input: () => ({ cursor: input.id }),
          }),
        ],
        [
          items.get.queryKey({ input: preparedItem }),
          items.get.queryOptions({ input: { params } }),
        ],
        [
          items.get.metadataKey({ input: { params } }),
          items.get.metadataOptions({ input: preparedItem }),
        ],
        [
          items.get.infiniteKey({ input: { params } }),
          items.get.infiniteOptions({
            ...inputless,
            input: () => ({ params }),
          }),
        ],
        [rpc.health.ping.queryKey(), rpc.health.ping.queryOptions()],
        [
          rpc.health.ping.infiniteKey(),
          rpc.health.ping.infiniteOptions(inputless),
        ],
        [items.list.metadataKey(), items.list.metadataOptions()],
        [items.list.infiniteKey(), items.list.infiniteOptions(inputless)],
        [http.ping.queryKey(), http.ping.queryOptions()],
      ] as const;

      for (const [key, options] of pairs) {
        expect(key).toStrictEqual(options.queryKey);
      }
    }
  );

  it("rejects non-object arguments and skipToken at runtime on input-bearing *Key builders", () => {
    // @ts-expect-error Runtime validation rejects a missing key options object.
    expect(() => rpc.users.get.queryKey(undefined)).toThrow(TypeError);
    // @ts-expect-error Runtime validation rejects a missing key options object.
    expect(() => rpc.users.pages.infiniteKey(undefined)).toThrow(TypeError);
    // @ts-expect-error Runtime validation rejects a missing key options object.
    expect(() => rpc.events.watch.streamedKey(undefined)).toThrow(TypeError);
    // @ts-expect-error Runtime validation rejects skipToken in key builders.
    expect(() => rpc.users.get.queryKey({ input: skipToken })).toThrow(
      "skipToken"
    );
    expect(() =>
      rpc.events.watch.streamedKey({
        // @ts-expect-error Runtime validation rejects skipToken in key builders.
        input: skipToken,
        maxChunks: 5,
      })
    ).toThrow("skipToken");
  });

  it("rejects skipToken before custom key encoders run", () => {
    const looseContract = RpcGroup.make(
      Rpc.make("read", { payload: Schema.Unknown, success: Schema.String })
    );

    const loose = createRpcQueryUtils(looseContract, {
      client: makeUnusedRpcClient(looseContract),
      keyEncoders: { read: () => "encoded" },
    });

    const encoded = createHttpApiQueryUtils(httpContract, {
      client: unusedHttpClient,
      keyEncoders: { items: { get: () => "encoded" } },
    });

    expect(() => loose.read.queryKey({ input: skipToken })).toThrow(
      "skipToken"
    );
    // @ts-expect-error Runtime validation rejects skipToken in key builders.
    expect(() => encoded.items.get.infiniteKey({ input: skipToken })).toThrow(
      "skipToken"
    );
    expect(loose.read.queryOptions({ input: skipToken }).queryFn).toBe(
      skipToken
    );
  });
});

describe("lazy-memoized frozen leaves", () => {
  it("returns plain frozen enumerable branches with lazy-memoized frozen leaves on RPC and HTTP trees", () => {
    expect({
      rpcIsProxy: types.isProxy(rpc),
      rpcBranchIsProxy: types.isProxy(rpc.users),
      rpcFrozen: Object.isFrozen(rpc),
      rpcBranchFrozen: Object.isFrozen(rpc.users),
      rpcGetLazy: isLazyLeafProperty(rpc.users, "get"),
      httpIsProxy: types.isProxy(http),
      httpBranchIsProxy: types.isProxy(http.items),
      httpFrozen: Object.isFrozen(http),
      httpBranchFrozen: Object.isFrozen(http.items),
      httpGetLazy: isLazyLeafProperty(http.items, "get"),
      httpPingLazy: isLazyLeafProperty(http, "ping"),
    }).toStrictEqual({
      rpcIsProxy: false,
      rpcBranchIsProxy: false,
      rpcFrozen: true,
      rpcBranchFrozen: true,
      rpcGetLazy: true,
      httpIsProxy: false,
      httpBranchIsProxy: false,
      httpFrozen: true,
      httpBranchFrozen: true,
      httpGetLazy: true,
      httpPingLazy: true,
    });

    const firstRpcLeaf = rpc.users.get;
    const firstHttpLeaf = http.items.get;
    const firstPingLeaf = http.ping;
    expect({
      rpcMemoized: firstRpcLeaf === rpc.users.get,
      rpcLeafFrozen: Object.isFrozen(firstRpcLeaf),
      httpMemoized: firstHttpLeaf === http.items.get,
      httpLeafFrozen: Object.isFrozen(firstHttpLeaf),
      pingMemoized: firstPingLeaf === http.ping,
      pingLeafFrozen: Object.isFrozen(firstPingLeaf),
    }).toStrictEqual({
      rpcMemoized: true,
      rpcLeafFrozen: true,
      httpMemoized: true,
      httpLeafFrozen: true,
      pingMemoized: true,
      pingLeafFrozen: true,
    });
  });

  it.effect(
    "preserves leaf laziness and PreparedInput ownership through configureUtils and QueryOwner.trackUtils",
    () =>
      Effect.gen(function* verifyConfigureAndTrackLaziness() {
        const configured = configureUtils(rpc, {
          query: { staleTime: 5000 },
          streamed: { maxChunks: 20 },
        });

        const sparseConfigured = configureUtils(rpc, {
          paths: {
            "users.get": { query: { staleTime: 1000 } },
          },
        });

        const owner = yield* Effect.promise(
          async () =>
            await acquireQueryOwner(async () => await Promise.resolve({}))
        );

        try {
          const tracked = owner.trackUtils(configured);

          const configuredAfterTrack = configureUtils(tracked, {
            query: { retry: false },
          });

          expect({
            configuredFrozen: Object.isFrozen(configured),
            configuredBranchFrozen: Object.isFrozen(configured.users),
            configuredGetLazy: isLazyLeafProperty(configured.users, "get"),
            configuredWatchLazy: isLazyLeafProperty(configured.events, "watch"),
            sparseGetLazy: isLazyLeafProperty(sparseConfigured.users, "get"),
            trackedFrozen: Object.isFrozen(tracked),
            trackedBranchFrozen: Object.isFrozen(tracked.users),
            trackedGetLazy: isLazyLeafProperty(tracked.users, "get"),
            configuredAfterTrackLazy: isLazyLeafProperty(
              configuredAfterTrack.users,
              "get"
            ),
          }).toStrictEqual({
            configuredFrozen: true,
            configuredBranchFrozen: true,
            configuredGetLazy: true,
            configuredWatchLazy: true,
            sparseGetLazy: true,
            trackedFrozen: true,
            trackedBranchFrozen: true,
            trackedGetLazy: true,
            configuredAfterTrackLazy: true,
          });

          const cachedRead = [
            "effect-api-query:v2:[]",
            "rpc",
            "users",
            "get",
            null,
            "query",
            { id: 9 },
          ];

          owner.queryClient.setQueryData(cachedRead, "user-9");

          const filteredTracked = owner.queryClient.getQueriesData(
            tracked.queryFilter({ view: "query" })
          );

          const filteredConfigured = owner.queryClient.getQueriesData(
            configuredAfterTrack.users.queryFilter({ view: "query" })
          );

          const firstTrackedLeaf = tracked.users.get;
          const prepared = prepareInput(firstTrackedLeaf, { id: 9 });
          expect({
            filteredTracked,
            filteredConfigured,
            filteredLeaf: configuredAfterTrack.users.get.queryFilter({
              view: "query",
              input: prepared,
            }).queryKey,
            rawMatchesTracked: rpc.users.get.queryKey({ input: prepared }),
            configuredMatchesTracked: configured.users.get.queryKey({
              input: prepared,
            }),
            configuredAfterTrackMatches:
              configuredAfterTrack.users.get.queryKey({ input: prepared }),
            streamedDefaultMatches: configured.events.watch.streamedKey({
              input: { channel: "ops" },
            }),
            trackedLeafMemoized: firstTrackedLeaf === tracked.users.get,
            trackedLeafFrozen: Object.isFrozen(firstTrackedLeaf),
          }).toStrictEqual({
            filteredTracked: [[cachedRead, "user-9"]],
            filteredConfigured: [[cachedRead, "user-9"]],
            filteredLeaf: cachedRead,
            rawMatchesTracked: tracked.users.get.queryKey({ input: prepared }),
            configuredMatchesTracked: tracked.users.get.queryKey({
              input: prepared,
            }),
            configuredAfterTrackMatches: tracked.users.get.queryKey({
              input: prepared,
            }),
            streamedDefaultMatches: rpc.events.watch.streamedKey({
              input: { channel: "ops" },
              maxChunks: 20,
            }),
            trackedLeafMemoized: true,
            trackedLeafFrozen: true,
          });
        } finally {
          yield* Effect.promise(async () => {
            await owner.dispose();
          });
        }
      })
  );
});
