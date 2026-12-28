import { describe, expect, it } from "@effect/vitest";
import {
  MutationObserver,
  QueryClient,
  QueryObserver,
  skipToken as queryCoreSkipToken,
} from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  createRpcQueryUtils,
  EffectRpcQueryConfigError,
  getExecutionCause,
  skipToken,
} from "#effect-api-query";

import { captureFailure } from "../fixtures/async";
import {
  group,
  makeClient,
  makeObjectClient,
  makeRpcTestClient,
} from "../fixtures/effect-rpc";
import { makeQueryClient } from "../fixtures/query-cache";

describe(createRpcQueryUtils, () => {
  it.effect(
    "preserves caller options while skipping a payload-bearing query",
    () =>
      Effect.gen(function* skipPayloadQuery() {
        const client = yield* makeClient();
        const runExit = Effect.runPromiseExitWith(yield* Effect.context());
        let executions = 0;

        const utils = createRpcQueryUtils(group, {
          client,
          keyPrefix: ["app"] as const,
          runtime: async (effect, options) => {
            executions += 1;

            return await runExit(effect, options);
          },
        });

        const supplied = Object.freeze({
          input: skipToken,
          initialData: { id: 1, locale: "en", name: "Ada" },
          select: (user: { name: string }) => user.name,
          staleTime: 30_000,
          gcTime: 0,
          meta: { source: "conditional" },
          retry: false as const,
        });

        const options = utils.users.get.queryOptions(supplied);
        expect({ ...options, structuralSharing: undefined }).toStrictEqual({
          initialData: supplied.initialData,
          select: supplied.select,
          staleTime: 30_000,
          gcTime: 0,
          meta: supplied.meta,
          retry: false,
          structuralSharing: undefined,
          queryFn: queryCoreSkipToken,
          queryKey: [
            'effect-api-query:v2:["app"]',
            "rpc",
            "users",
            "get",
            null,
            "query",
          ],
        });
        const queryClient = new QueryClient();
        const observer = new QueryObserver(queryClient, options);
        const unsubscribe = observer.subscribe(() => {});
        yield* Effect.promise(async () => {
          await queryClient.invalidateQueries({ queryKey: utils.users.key() });
        });
        expect(observer.getCurrentResult()).toMatchObject({
          data: "Ada",
          fetchStatus: "idle",
        });
        expect(executions).toBe(0);
        unsubscribe();
        queryClient.clear();
      })
  );

  it.effect("creates frozen nested utilities and semantic keys", () =>
    Effect.gen(function* buildFrozenUtilityKeys() {
      const client = yield* makeClient();

      const utils = createRpcQueryUtils(group, {
        client,
        keyPrefix: ["app"] as const,
      });

      expect({
        root: utils.key(),
        branch: utils.users.key(),
        leaf: utils.users.get.key(),
        mutation: utils.users.get.mutationKey(),
        query: utils.users.get.queryKey({ input: { id: 1 } }),
        prototypeName: utils.toString.child.key(),
        stream: utils.events.watch.key(),
        streamed: utils.events.watch
          .streamedKey({ maxChunks: "unbounded" })
          .slice(0, -1),
        live: utils.events.watch.liveKey(),
      }).toStrictEqual({
        root: ['effect-api-query:v2:["app"]', "rpc"],
        branch: ['effect-api-query:v2:["app"]', "rpc", "users"],
        leaf: ['effect-api-query:v2:["app"]', "rpc", "users", "get", null],
        mutation: [
          'effect-api-query:v2:["app"]',
          "rpc",
          "users",
          "get",
          null,
          "mutation",
        ],
        query: [
          'effect-api-query:v2:["app"]',
          "rpc",
          "users",
          "get",
          null,
          "query",
          { id: 1, locale: "en" },
        ],
        prototypeName: [
          'effect-api-query:v2:["app"]',
          "rpc",
          "toString",
          "child",
          null,
        ],
        stream: ['effect-api-query:v2:["app"]', "rpc", "events", "watch", null],
        streamed: [
          'effect-api-query:v2:["app"]',
          "rpc",
          "events",
          "watch",
          null,
          "streamed",
        ],
        live: [
          'effect-api-query:v2:["app"]',
          "rpc",
          "events",
          "watch",
          null,
          "live",
        ],
      });
    })
  );

  it.effect(
    "normalizes undefined queries, preserves undefined mutations, and adds no freshness or retry policy",
    () =>
      Effect.gen(function* normalizeUndefinedQueryData() {
        const client = yield* makeClient();
        const queryClient = new QueryClient();

        const utils = createRpcQueryUtils(group, {
          client,
          keyPrefix: ["app"] as const,
        });

        const options = utils.health.ping.queryOptions();

        expect(new Set(Object.keys(options))).toStrictEqual(
          new Set(["queryFn", "queryKey", "structuralSharing"])
        );

        const queryResult = yield* Effect.promise(
          async () => await queryClient.query(options)
        );

        expect(queryResult).toBeNull();

        const mutation = new MutationObserver(
          queryClient,
          utils.health.ping.mutationOptions()
        );

        yield* Effect.promise(async () => {
          await expect(mutation.mutate()).resolves.toBeUndefined();
        });
      })
  );

  it.effect("projects ordinary reflected objects with literal RPC paths", () =>
    Effect.gen(function* reflectLiteralRpcPaths() {
      const Status = Rpc.make("status", { success: Schema.Void });

      const BracketOnly = Rpc.make("billing-history.list all", {
        success: Schema.Void,
      });

      const reflectedGroup = RpcGroup.make(Status, BracketOnly);

      const client = yield* makeRpcTestClient(reflectedGroup, {
        "billing-history.list all": () => Effect.void,
        status: () => Effect.void,
      });

      const utils = createRpcQueryUtils(reflectedGroup, {
        client,
        keyPrefix: ["app"] as const,
      });

      expect(Object.getPrototypeOf(utils)).toBe(Object.prototype);
      expect(Reflect.ownKeys(utils)).toStrictEqual([
        "key",
        "queryFilter",
        "status",
        "billing-history",
      ]);
      expect(utils["billing-history"]["list all"].key()).toStrictEqual([
        'effect-api-query:v2:["app"]',
        "rpc",
        "billing-history",
        "list all",
        null,
      ]);
      expect(
        yield* Effect.promise(async () => await Promise.resolve(utils))
      ).toBe(utils);
    })
  );

  it.effect(
    "freezes the owned tree without freezing fresh options or caller values",
    () =>
      Effect.gen(function* preserveOptionsOwnership() {
        const client = yield* makeClient();

        const utils = createRpcQueryUtils(group, {
          client,
          keyPrefix: ["app"] as const,
        });

        const queryMeta = { source: "caller" };
        const infiniteMeta = { source: "infinite-caller" };
        const mutationMeta = { source: "caller" };

        const firstInfinite = utils.users.get.infiniteOptions({
          getNextPageParam: (): undefined => {},
          initialPageParam: 0,
          input: (id: number) => ({ id }),
          meta: infiniteMeta,
        });

        const secondInfinite = utils.users.get.infiniteOptions({
          getNextPageParam: (): undefined => {},
          initialPageParam: 0,
          input: (id: number) => ({ id }),
          meta: infiniteMeta,
        });

        const firstQuery = utils.users.get.queryOptions({
          input: { id: 1 },
          meta: queryMeta,
        });

        const secondQuery = utils.users.get.queryOptions({
          input: { id: 1 },
          meta: queryMeta,
        });

        const firstMutation = utils.users.get.mutationOptions({
          meta: mutationMeta,
        });

        const secondMutation = utils.users.get.mutationOptions({
          meta: mutationMeta,
        });

        for (const [first, second, meta] of [
          [firstInfinite, secondInfinite, infiniteMeta],
          [firstQuery, secondQuery, queryMeta],
          [firstMutation, secondMutation, mutationMeta],
        ] as const) {
          expect({
            fresh: first !== second,
            frozen: Object.isFrozen(first),
            retainsMeta: first.meta === meta,
            freezesMeta: Object.isFrozen(meta),
          }).toStrictEqual({
            fresh: true,
            frozen: false,
            retainsMeta: true,
            freezesMeta: false,
          });
        }
      })
  );

  it.effect(
    "uses the empty namespace when keyPrefix is omitted and rejects explicitly empty prefixes",
    () =>
      Effect.gen(function* testOptionalKeyPrefix() {
        const client = yield* makeClient();
        const utils = createRpcQueryUtils(group, { client });
        expect(utils.key()).toStrictEqual(["effect-api-query:v2:[]", "rpc"]);
        expect(utils.users.get.queryKey({ input: { id: 7 } })).toStrictEqual([
          "effect-api-query:v2:[]",
          "rpc",
          "users",
          "get",
          null,
          "query",
          { id: 7, locale: "en" },
        ]);
        expect(() =>
          // @ts-expect-error Runtime validation rejects an empty key prefix.
          createRpcQueryUtils(group, { client, keyPrefix: [] })
        ).toThrow(expect.objectContaining({ code: "InvalidKeyPrefix" }));
        expect(() =>
          // @ts-expect-error Runtime validation rejects an explicit undefined key prefix.
          createRpcQueryUtils(group, { client, keyPrefix: undefined })
        ).toThrow(expect.objectContaining({ code: "InvalidKeyPrefix" }));
      })
  );

  it.effect("executes every view through a default tag-keyed RpcClient", () =>
    Effect.gen(function* executeObjectClient() {
      const client = yield* makeObjectClient({
        "events.watch": () => Stream.fromIterable(["one", "two"]),
      });

      const utils = createRpcQueryUtils(group, { client });
      const queryClient = yield* makeQueryClient();

      const user = yield* Effect.promise(
        async () =>
          await queryClient.query(
            utils.users.get.queryOptions({ input: { id: 3 } })
          )
      );

      const mutation = new MutationObserver(
        queryClient,
        utils.users.get.mutationOptions()
      );

      const mutated = yield* Effect.promise(
        async () => await mutation.mutate({ id: 4, locale: "fr" })
      );

      const chunks = yield* Effect.promise(
        async () =>
          await queryClient.query(
            utils.events.watch.streamedOptions({ maxChunks: 10 })
          )
      );

      const live = yield* Effect.promise(
        async () => await queryClient.query(utils.events.watch.liveOptions())
      );

      expect({ user, mutated, chunks, live }).toStrictEqual({
        user: { id: 3, locale: "en", name: "Ada" },
        mutated: { id: 4, locale: "fr", name: "Ada" },
        chunks: ["one", "two"],
        live: "two",
      });
    })
  );

  it.effect("calls tag-keyed client methods on their own receiver", () =>
    Effect.gen(function* preserveClientReceiver() {
      let observedMarker: string | undefined;

      class StatefulClient {
        readonly marker = "bound";
        "ping.run"() {
          observedMarker = this.marker;

          return Effect.void;
        }
      }

      const utils = createRpcQueryUtils(RpcGroup.make(Rpc.make("ping.run")), {
        client: new StatefulClient(),
      });

      const queryClient = yield* makeQueryClient();

      const data = yield* Effect.promise(
        async () => await queryClient.query(utils.ping.run.queryOptions())
      );

      expect({ data, observedMarker }).toStrictEqual({
        data: null,
        observedMarker: "bound",
      });
    })
  );

  it.effect("starts no call with an already aborted signal", () =>
    Effect.gen(function* refuseAbortedCall() {
      const writeGroup = RpcGroup.make(
        Rpc.make("write", { success: Schema.Int })
      );

      let writes = 0;

      const client = yield* makeRpcTestClient(writeGroup, {
        write: () =>
          Effect.sync(() => {
            writes += 1;

            return writes;
          }),
      });

      const { write } = createRpcQueryUtils(writeGroup, { client });

      const error = yield* Effect.promise(
        async () =>
          await captureFailure(write.call({ signal: AbortSignal.abort() }))
      );

      const cause = getExecutionCause(error);
      expect(cause && Cause.hasInterruptsOnly(cause)).toBe(true);
      expect(writes).toBe(0);
    })
  );

  it("rejects tag-keyed clients without a method for every RPC", () => {
    const pingGroup = RpcGroup.make(
      Rpc.make("ping.run", { success: Schema.String })
    );

    // @ts-expect-error Runtime validation rejects a client without RPC methods.
    expect(() => createRpcQueryUtils(pingGroup, { client: {} })).toThrow(
      EffectRpcQueryConfigError
    );
    expect(() =>
      createRpcQueryUtils(
        RpcGroup.make(Rpc.make("toString", { success: Schema.String })),
        // @ts-expect-error Runtime validation rejects inherited Object.prototype methods.
        { client: {} }
      )
    ).toThrow(EffectRpcQueryConfigError);
    expect(() =>
      createRpcQueryUtils(pingGroup, {
        // @ts-expect-error Runtime validation rejects non-function RPC methods.
        client: { "ping.run": "not-a-function" },
      })
    ).toThrow(
      expect.objectContaining({
        code: "InvalidRpcClient",
        rpcTag: "ping.run",
      })
    );
    // @ts-expect-error Runtime validation rejects options without a layer or client.
    expect(() => createRpcQueryUtils(pingGroup, {})).toThrow(
      "Pass a `layer`, or a ready tag-keyed or flat RpcClient as `client`"
    );
  });

  it.effect(
    "accepts ManagedRuntime and object runtimes with receiver preserved",
    () =>
      Effect.gen(function* testUnifiedRuntime() {
        const client = yield* makeClient();
        const runExit = Effect.runPromiseExitWith(yield* Effect.context());
        const managed = ManagedRuntime.make(Layer.empty);
        const queryClient = new QueryClient();

        try {
          const managedUtils = createRpcQueryUtils(group, {
            client,
            runtime: managed,
          });

          const user = yield* Effect.promise(
            async () =>
              await queryClient.query(
                managedUtils.users.get.queryOptions({ input: { id: 9 } })
              )
          );

          expect(user).toStrictEqual({ id: 9, locale: "en", name: "Ada" });

          let observedTag: string | undefined;

          const objectRuntime = {
            tag: "custom-runtime",
            async runPromiseExit<A, E>(
              this: { readonly tag: string },
              effect: Effect.Effect<A, E>,
              options?: { readonly signal?: AbortSignal }
            ) {
              observedTag = this.tag;

              return await runExit(effect, options);
            },
          };

          const objectUtils = createRpcQueryUtils(group, {
            client,
            runtime: objectRuntime,
          });

          const ping = yield* Effect.promise(
            async () =>
              await queryClient.query(objectUtils.health.ping.queryOptions())
          );

          expect({ ping, observedTag }).toStrictEqual({
            ping: null,
            observedTag: "custom-runtime",
          });
        } finally {
          queryClient.clear();
          yield* Effect.promise(async () => {
            await managed.dispose();
          });
        }
      })
  );
});
