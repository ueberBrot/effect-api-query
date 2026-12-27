import { User } from "@effect-api-query/contracts";
import { it } from "@effect/vitest";
import { MutationObserver, noop, QueryObserver } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiTest from "effect/http-api/HttpApiTest";
import * as HttpServer from "effect/http/HttpServer";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Rpc from "effect/rpc/Rpc";
import type * as RpcClient from "effect/rpc/RpcClient";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { describe, expect, it as test } from "vite-plus/test";

import {
  createHttpApiQueryUtils,
  createRpcQueryUtils,
} from "#effect-api-query";

import { makeRpcTestClient } from "../fixtures/effect-rpc.ts";
import { makeControlledUserWrites } from "../fixtures/optimistic-users.ts";
import { makeQueryClient } from "../fixtures/query-cache";
import { makeUserEventConsumer } from "../fixtures/user-events.ts";
import { Profile } from "../types/docs-hydration-rich.ts";
import {
  Cursor,
  HistoryElement,
  prepareViewHydration,
  prepareViewSnapshot,
  ProfilePage,
  SnapshotDecoding,
  SnapshotEncoding,
} from "../types/docs-hydration-views.ts";

describe("cache recipes", () => {
  test("refreshes event cursors once and defers gaps until an overlapping write settles", async () => {
    const fixture = await Effect.runPromise(makeControlledUserWrites());
    const scope = Scope.makeUnsafe();
    const reactivity = Effect.runSync(Reactivity.make);
    const { application } = fixture;
    const { rpcQuery, httpQuery, queryClient } = application;

    const ada = new User({
      id: 1,
      revision: "user-1",
      name: "Ada",
      locale: "en",
    });

    const key = rpcQuery.users.get.queryKey({
      input: { id: 1, locale: "en" },
    });

    const diagnostic = rpcQuery.diagnostics.status.queryKey();
    fixture.seed([ada]);
    queryClient.setQueryData(key, ada);
    queryClient.setQueryData(diagnostic, { started: 0, interrupted: 0 });
    queryClient.setQueryData(rpcQuery.users.list.queryKey(), [ada]);
    queryClient.setQueryData(httpQuery.users.list.queryKey(), [ada]);
    let finish: (() => Promise<void>) | undefined;

    try {
      const consumer = await Effect.runPromise(
        makeUserEventConsumer(application, reactivity).pipe(
          Scope.provide(scope)
        )
      );

      const event = {
        schema: "users.v1",
        ownerKey: consumer.ownerKey,
        cursor: 1,
        kind: "user.changed",
        id: 1,
        locale: "en",
      } as const;

      const firstDelivery = await Effect.runPromise(consumer.deliver(event));
      await consumer.flush();
      expect({
        delivered: firstDelivery,
        invalidated: queryClient.getQueryState(key)?.isInvalidated,
      }).toStrictEqual({ delivered: true, invalidated: true });
      queryClient.setQueryData(key, ada);

      const duplicateDelivery = await Effect.runPromise(
        consumer.deliver(event)
      );

      await consumer.flush();
      expect({
        delivered: duplicateDelivery,
        invalidated: queryClient.getQueryState(key)?.isInvalidated,
      }).toStrictEqual({ delivered: false, invalidated: false });

      const mutation = new MutationObserver(
        queryClient,
        application.userWrites.rpcCreate()
      ).mutate({
        name: "Grace",
      });

      const creation = await fixture.nextCreate();
      finish = async () => {
        await creation.succeed(
          new User({ id: 2, revision: "user-2", name: "Grace", locale: "en" })
        );
        await mutation;
      };

      const gapDelivery = await Effect.runPromise(
        consumer.deliver({ ...event, cursor: 3 })
      );

      await consumer.flush();
      expect({
        delivered: gapDelivery,
        invalidated: queryClient.getQueryState(key)?.isInvalidated,
      }).toStrictEqual({ delivered: true, invalidated: false });
      await finish();
      await consumer.flush();
      expect({
        invalidated: queryClient.getQueryState(key)?.isInvalidated,
        diagnosticInvalidated:
          queryClient.getQueryState(diagnostic)?.isInvalidated,
        cursor: consumer.cursor(),
      }).toStrictEqual({
        invalidated: true,
        diagnosticInvalidated: false,
        cursor: 3,
      });
      const resumedCursor = await Effect.runPromise(consumer.resume(false));
      await consumer.flush();
      await Effect.runPromise(Scope.close(scope, Exit.void));
      queryClient.setQueryData(key, ada);
      reactivity.invalidateUnsafe([consumer.reactivityKeys.all]);
      await consumer.flush();

      const retiredDelivery = await Effect.runPromise(
        consumer.deliver({ ...event, cursor: 4 })
      );

      expect({
        resumedCursor,
        invalidated: queryClient.getQueryState(key)?.isInvalidated,
        delivered: retiredDelivery,
      }).toStrictEqual({
        resumedCursor: 0,
        invalidated: false,
        delivered: false,
      });
    } finally {
      await finish?.();
      await Effect.runPromise(Scope.close(scope, Exit.void));
      await application.dispose();
    }
  });

  test("reads again when an event arrives during a first load", async () => {
    const fixture = await Effect.runPromise(makeControlledUserWrites());
    const scope = Scope.makeUnsafe();
    const { application } = fixture;
    const { queryClient, rpcQuery } = application;
    const options = rpcQuery.users.list.queryOptions();

    const grace = new User({
      id: 1,
      revision: "user-1",
      name: "Grace",
      locale: "en",
    });

    fixture.holdLists();
    const observer = new QueryObserver(queryClient, options);
    const unsubscribe = observer.subscribe(noop);

    try {
      const consumer = await Effect.runPromise(
        makeUserEventConsumer(
          application,
          Effect.runSync(Reactivity.make)
        ).pipe(Scope.provide(scope))
      );

      const before = await fixture.nextList();

      await Effect.runPromise(
        consumer.deliver({
          schema: "users.v1",
          ownerKey: consumer.ownerKey,
          cursor: 1,
          kind: "users.changed",
        })
      );

      const after = await fixture.nextList();
      await before.succeed([]);
      await after.succeed([grace]);
      await consumer.flush();

      expect(queryClient.getQueryData(options.queryKey)).toStrictEqual([grace]);
    } finally {
      unsubscribe();
      await Effect.runPromise(Scope.close(scope, Exit.void));
      await application.dispose();
    }
  });

  it.effect(
    "hydrates undefined history elements and rich infinite page parameters with paired codecs",
    () =>
      Effect.gen(function* hydratesStreamAndInfiniteViews() {
        const profile = new Profile({
          name: "Ada",
          credits: 9_007_199_254_740_993n,
          avatar: new Uint8Array([0, 1, 255]),
        });

        const group = RpcGroup.make(
          Rpc.make("watch", { success: HistoryElement, stream: true }),
          Rpc.make("latest", {
            success: Schema.UndefinedOr(Profile),
            stream: true,
          }),
          Rpc.make("page", {
            payload: { offset: Schema.BigIntFromString },
            success: ProfilePage,
          })
        );

        const createViews = (
          client: RpcClient.RpcClient.Flat<RpcGroup.Rpcs<typeof group>>
        ) => ({
          history: createRpcQueryUtils(group, {
            client,
            keyPrefix: ["hydration-views", "history"],
          }).watch.streamedOptions({
            meta: { snapshotView: "history" },
            maxChunks: "unbounded",
          }),
          infinite: createRpcQueryUtils(group, {
            client,
            keyPrefix: ["hydration-views", "infinite"],
          }).page.infiniteOptions({
            meta: { snapshotView: "infinite" },
            initialPageParam: new Cursor({ offset: 0n }),
            input: (cursor) => ({ offset: cursor.offset }),
            getNextPageParam: () => {},
          }),
          latest: createRpcQueryUtils(group, {
            client,
            keyPrefix: ["hydration-views", "live"],
          }).latest.liveOptions({ meta: { snapshotView: "live" } }),
        });

        const client = yield* makeRpcTestClient(group, {
          watch: () => Stream.make(profile, undefined, null),
          latest: () => Stream.fromIterable([undefined]),
          page: () => Effect.succeed({ rows: [profile], next: null }),
        });

        const refreshed = new Profile({
          name: "Grace",
          credits: 42n,
          avatar: new Uint8Array([7]),
        });

        let browserReads = 0;

        const browserClient = yield* makeRpcTestClient(group, {
          watch: () => {
            browserReads += 1;

            return Stream.make(refreshed, undefined, null);
          },
          latest: () => {
            browserReads += 1;

            return Stream.succeed(refreshed);
          },
          page: () =>
            Effect.sync(() => {
              browserReads += 1;

              return { rows: [refreshed], next: null };
            }),
        });

        const { history, infinite, latest } = createViews(client);
        const browserViews = createViews(browserClient);
        const server = yield* makeQueryClient();
        const browser = yield* makeQueryClient();
        yield* Effect.promise(async () => await server.query(history));
        yield* Effect.promise(async () => await server.infiniteQuery(infinite));
        expect(
          yield* Effect.promise(async () => await server.query(latest))
        ).toBeNull();

        const json = yield* prepareViewSnapshot(server).pipe(
          Effect.provideService(SnapshotEncoding, {
            beforeEncode: Effect.void,
          })
        );

        yield* prepareViewHydration(browser, json).pipe(
          Effect.provideService(SnapshotDecoding, {
            beforeDecode: Effect.void,
          })
        );
        const restored = browser.getQueryData(history.queryKey);
        const first = restored?.[0];

        if (!(first instanceof Profile)) {
          throw new TypeError("Expected a decoded Profile");
        }

        const page = browser.getQueryData(infinite.queryKey);
        /* oxlint-disable typescript/no-unsafe-assignment */
        expect({
          history: restored,
          summary: first.summary(),
          avatar: first.avatar,
          cursor: page?.pageParams[0],
          atStart: page?.pageParams[0]?.isStart(),
          page: page?.pages[0]?.rows[0]?.summary(),
          latest: browser.getQueryData(browserViews.latest.queryKey),
          reads: browserReads,
        }).toStrictEqual({
          history: [expect.any(Profile), undefined, null],
          summary: "Ada: 9007199254740993 credits",
          avatar: new Uint8Array([0, 1, 255]),
          cursor: expect.any(Cursor),
          atStart: true,
          page: "Ada: 9007199254740993 credits",
          latest: null,
          reads: 0,
        });

        /* oxlint-enable typescript/no-unsafe-assignment */
        const newHistory = yield* Effect.promise(
          async () => await browser.query(browserViews.history)
        );

        const newPages = yield* Effect.promise(
          async () => await browser.infiniteQuery(browserViews.infinite)
        );

        const newLatest = yield* Effect.promise(
          async () => await browser.query(browserViews.latest)
        );

        const [newFirst] = newHistory;

        if (!(newFirst instanceof Profile) || !(newLatest instanceof Profile)) {
          throw new TypeError("Expected browser-refetched Profile instances");
        }

        /* oxlint-disable typescript/no-unsafe-assignment */
        expect({
          history: newHistory,
          summary: newFirst.summary(),
          avatar: newFirst.avatar,
          cursor: newPages.pageParams[0],
          atStart: newPages.pageParams[0]?.isStart(),
          page: newPages.pages[0]?.rows[0]?.summary(),
          latest: newLatest.summary(),
          reads: browserReads,
        }).toStrictEqual({
          history: [expect.any(Profile), undefined, null],
          summary: "Grace: 42 credits",
          avatar: new Uint8Array([7]),
          cursor: expect.any(Cursor),
          atStart: true,
          page: "Grace: 42 credits",
          latest: "Grace: 42 credits",
          reads: 3,
        });
        /* oxlint-enable typescript/no-unsafe-assignment */
      })
  );
});

it.effect(
  "merges global, registered and call-site defaults for native RPC and HTTP reads",
  () =>
    Effect.gen(function* mergesNativeQueryDefaults() {
      const group = RpcGroup.make(
        Rpc.make("users.read", {
          payload: { id: Schema.Int },
          success: Schema.String,
        })
      );

      const api = HttpApi.make("defaults-recipe").add(
        HttpApiGroup.make("users").add(
          HttpApiEndpoint.get("read", "/read/:id", {
            params: { id: Schema.Int },
            success: Schema.String,
          })
        )
      );

      const calls = { rpc: 0, http: 0 };

      const read = (adapter: "rpc" | "http") =>
        Effect.sync(() => {
          calls[adapter] += 1;

          return "server";
        });

      const rpcClient = yield* makeRpcTestClient(group, {
        "users.read": () => read("rpc"),
      });

      const httpClient = yield* HttpApiTest.groups(api, ["users"]).pipe(
        Effect.provide(
          HttpApiBuilder.group(api, "users", (handlers) =>
            handlers.handle("read", () => read("http"))
          )
        )
      );

      const rpc = createRpcQueryUtils(group, {
        client: rpcClient,
        keyPrefix: ["defaults-rpc"],
      });

      const http = createHttpApiQueryUtils(api, {
        client: httpClient,
        keyPrefix: ["defaults-http"],
      });

      for (const adapter of ["rpc", "http"] as const) {
        const queryClient = yield* makeQueryClient({
          defaultOptions: {
            queries: { staleTime: 30_000, gcTime: 600_000, retry: false },
          },
        });

        const rootKey = adapter === "rpc" ? rpc.key() : http.key();

        const branchKey =
          adapter === "rpc" ? rpc.users.key() : http.users.key();

        const leafKey =
          adapter === "rpc" ? rpc.users.read.key() : http.users.read.key();

        const key =
          adapter === "rpc"
            ? rpc.users.read.queryKey({ input: { id: 1 } })
            : http.users.read.queryKey({ input: { params: { id: 1 } } });

        queryClient.setQueryDefaults(rootKey, {
          staleTime: 60_000,
          queryKeyHashFn: (queryKey) => `defaults:${JSON.stringify(queryKey)}`,
        });
        queryClient.setQueryDefaults(branchKey, { retry: 2 });
        queryClient.setQueryDefaults([...leafKey, "query"], {
          staleTime: 120_000,
        });
        expect(
          yield* Effect.promise(async () =>
            adapter === "rpc"
              ? await queryClient.query(
                  rpc.users.read.queryOptions({ input: { id: 1 } })
                )
              : await queryClient.query(
                  http.users.read.queryOptions({
                    input: { params: { id: 1 } },
                  })
                )
          )
        ).toBe("server");
        expect(
          queryClient.getQueryCache().find({ queryKey: key, exact: true })
            ?.options
        ).toMatchObject({
          staleTime: 120_000,
          gcTime: 600_000,
          retry: 2,
        });
        queryClient.setQueryData(key, "native");

        const cached = yield* Effect.promise(async () =>
          adapter === "rpc"
            ? await queryClient.query(
                rpc.users.read.queryOptions({ input: { id: 1 } })
              )
            : await queryClient.query(
                http.users.read.queryOptions({
                  input: { params: { id: 1 } },
                })
              )
        );

        expect({ data: cached, calls: calls[adapter] }).toStrictEqual({
          data: "native",
          calls: 1,
        });
        expect(
          yield* Effect.promise(async () =>
            adapter === "rpc"
              ? await queryClient.query(
                  rpc.users.read.queryOptions({
                    input: { id: 1 },
                    staleTime: 0,
                    retry: false,
                  })
                )
              : await queryClient.query(
                  http.users.read.queryOptions({
                    input: { params: { id: 1 } },
                    staleTime: 0,
                    retry: false,
                  })
                )
          )
        ).toBe("server");
        expect({
          options: queryClient
            .getQueryCache()
            .find({ queryKey: key, exact: true })?.options,
          calls: calls[adapter],
          data: queryClient.getQueryData(key),
          entries: queryClient.getQueryCache().getAll().length,
        }).toMatchObject({
          options: { staleTime: 0, gcTime: 600_000, retry: false },
          calls: 2,
          data: "server",
          entries: 1,
        });
      }
    }).pipe(Effect.provide(HttpServer.layerServices))
);
