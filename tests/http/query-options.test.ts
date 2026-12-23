import { describe, expect, it } from "@effect/vitest";
import { InfiniteQueryObserver, QueryObserver } from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiTest from "effect/http-api/HttpApiTest";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import { createHttpApiQueryUtils, skipToken } from "#effect-api-query";

import { makeQueryClient } from "../fixtures/query-cache";

const Page = Schema.Struct({
  items: Schema.Array(Schema.String),
  next: Schema.NullOr(Schema.Finite),
});

const Api = HttpApi.make("pages").add(
  HttpApiGroup.make("users").add(
    HttpApiEndpoint.get("list", "/users", {
      query: { cursor: Schema.FiniteFromString, filter: Schema.String },
      success: Page,
      error: Schema.String,
    })
  )
);

describe("HTTP query options", () => {
  it.effect(
    "maps HTTP page requests, partitions stable filters, and refetches through native invalidation",
    () =>
      Effect.gen(function* mapsPageRequests() {
        const requests: { cursor: number; filter: string }[] = [];

        const handlers = HttpApiBuilder.group(Api, "users", (group) =>
          group.handle("list", ({ query }) => {
            requests.push(query);

            return Effect.succeed({
              items: [`${query.filter}:${query.cursor}`],
              next: query.cursor < 1 ? query.cursor + 1 : null,
            });
          })
        );

        const client = yield* HttpApiTest.groups(Api, ["users"]).pipe(
          Effect.provide(Layer.mergeAll(handlers, HttpServer.layerServices))
        );

        const utils = createHttpApiQueryUtils(Api, {
          client,
          keyPrefix: ["test"],
        });

        const queryClient = yield* makeQueryClient({
          defaultOptions: { queries: { retry: false } },
        });

        const options = utils.users.list.infiniteOptions({
          initialPageParam: 0,
          input: (cursor) => ({ query: { cursor, filter: "active" } }),
          getNextPageParam: (lastPage) => lastPage.next,
          staleTime: Infinity,
        });

        const observer = new InfiniteQueryObserver(queryClient, options);
        const unsubscribe = observer.subscribe(() => {});
        yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
        yield* Effect.promise(async () => {
          await observer.refetch();
          await observer.fetchNextPage();
        });
        expect(observer.getCurrentResult().data).toStrictEqual({
          pages: [
            { items: ["active:0"], next: 1 },
            { items: ["active:1"], next: null },
          ],
          pageParams: [0, 1],
        });
        expect(
          yield* Effect.promise(
            async () =>
              await queryClient.query(
                utils.users.list.queryOptions({
                  input: { query: { cursor: 42, filter: "active" } },
                  staleTime: Infinity,
                })
              )
          )
        ).toStrictEqual({ items: ["active:42"], next: null });
        expect(options.queryKey).toStrictEqual([
          'effect-api-query:v2:["test"]',
          "http",
          "pages",
          "users",
          "list",
          null,
          "infinite",
          { query: { cursor: "0", filter: "active" } },
        ]);
        expect([
          utils.users.list.infiniteKey({
            input: { query: { cursor: 0, filter: "archived" } },
          }),
          utils.users.list.queryKey({
            input: { query: { cursor: 0, filter: "active" } },
          }),
        ]).not.toContainEqual(options.queryKey);
        requests.length = 0;
        yield* Effect.promise(async () => {
          await queryClient.invalidateQueries({
            queryKey: utils.users.list.key(),
          });
        });
        expect(requests).toStrictEqual([
          { cursor: 0, filter: "active" },
          { cursor: 1, filter: "active" },
        ]);
      })
  );

  for (const failure of ["declared", "encoding"] as const) {
    it.effect(
      `preserves cached HTTP pages after a later ${failure} failure`,
      () =>
        Effect.gen(function* preservesCachedPages() {
          const handlers = HttpApiBuilder.group(Api, "users", (group) =>
            group.handle("list", ({ query }) =>
              query.cursor === 0
                ? Effect.succeed({ items: ["first"], next: 1 })
                : Effect.fail("page unavailable")
            )
          );

          const client = yield* HttpApiTest.groups(Api, ["users"]).pipe(
            Effect.provide(Layer.mergeAll(handlers, HttpServer.layerServices))
          );

          const utils = createHttpApiQueryUtils(Api, {
            client,
            keyPrefix: ["test"],
          });

          const queryClient = yield* makeQueryClient({
            defaultOptions: { queries: { retry: false } },
          });

          const options = utils.users.list.infiniteOptions({
            initialPageParam: 0,
            input: (cursor) => ({
              query: {
                cursor:
                  failure === "encoding" && cursor === 1 ? Number.NaN : cursor,
                filter: "active",
              },
            }),
            getNextPageParam: (page) => page.next,
          });

          yield* Effect.promise(
            async () => await queryClient.infiniteQuery(options)
          );
          const observer = new InfiniteQueryObserver(queryClient, options);

          const result = yield* Effect.promise(
            async () => await observer.fetchNextPage()
          );

          expect(result.error).toMatchObject({
            _tag: "EffectHttpApiQueryError",
            operation: "infinite",
            apiId: "pages",
            groupId: "users",
            endpoint: "list",
            method: "GET",
          });
          const { error } = result;

          if (error === null) {
            throw new Error("Expected the later HTTP page request to fail");
          }

          const cause = Cause.squash(error.cause);

          const normalizedCause = Predicate.isObject(cause)
            ? { _tag: cause["_tag"] }
            : cause;

          expect(normalizedCause).toStrictEqual(
            failure === "declared"
              ? "page unavailable"
              : { _tag: "SchemaError" }
          );
          expect(result.data).toStrictEqual({
            pages: [{ items: ["first"], next: 1 }],
            pageParams: [0],
          });
        })
    );
  }

  it.effect(
    "skips HTTP queries without encoding or execution and retains native options",
    () =>
      Effect.gen(function* skipsQueries() {
        let requests = 0;
        let encodings = 0;

        const handlers = HttpApiBuilder.group(Api, "users", (group) =>
          group.handle("list", () => {
            requests += 1;

            return Effect.succeed({ items: [], next: null });
          })
        );

        const client = yield* HttpApiTest.groups(Api, ["users"]).pipe(
          Effect.provide(Layer.mergeAll(handlers, HttpServer.layerServices))
        );

        const utils = createHttpApiQueryUtils(Api, {
          client,
          keyPrefix: ["test"],
          keyEncoders: {
            users: {
              list: (input) => {
                encodings += 1;

                return input.query;
              },
            },
          },
        });

        const queryClient = yield* makeQueryClient();

        const options = utils.users.list.queryOptions({
          input: skipToken,
          staleTime: 123,
          meta: { label: "waiting" },
        });

        const infinite = utils.users.list.infiniteOptions({
          input: skipToken,
          initialPageParam: 0,
          getNextPageParam: (page) => page.next,
          retry: false,
        });

        const observer = new QueryObserver(queryClient, options);
        const pages = new InfiniteQueryObserver(queryClient, infinite);
        const unsubscribe = observer.subscribe(() => {});
        const unsubscribePages = pages.subscribe(() => {});
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            unsubscribe();
            unsubscribePages();
          })
        );
        expect(options).toMatchObject({
          queryFn: skipToken,
          queryKey: [
            'effect-api-query:v2:["test"]',
            "http",
            "pages",
            "users",
            "list",
            null,
            "query",
          ],
          staleTime: 123,
          meta: { label: "waiting" },
        });
        expect(infinite).toMatchObject({
          queryFn: skipToken,
          queryKey: [
            'effect-api-query:v2:["test"]',
            "http",
            "pages",
            "users",
            "list",
            null,
            "infinite",
          ],
          retry: false,
        });
        expect({
          queryHasInput: Object.hasOwn(options, "input"),
          infiniteHasInput: Object.hasOwn(infinite, "input"),
        }).toStrictEqual({ queryHasInput: false, infiniteHasInput: false });
        yield* Effect.promise(async () => {
          await queryClient.invalidateQueries({ queryKey: utils.key() });
        });
        expect({
          queryStatus: observer.getCurrentResult().fetchStatus,
          infiniteStatus: pages.getCurrentResult().fetchStatus,
          encodings,
          requests,
        }).toStrictEqual({
          queryStatus: "idle",
          infiniteStatus: "idle",
          encodings: 0,
          requests: 0,
        });
      })
  );

  it.effect(
    "normalizes no-content pages and owns query fields while retaining caller policy",
    () =>
      Effect.gen(function* normalizesNoContentPages() {
        const api = HttpApi.make("no-content").add(
          HttpApiGroup.make("actions", { topLevel: true }).add(
            HttpApiEndpoint.post("refresh", "/refresh")
          )
        );

        const handlers = HttpApiBuilder.group(api, "actions", (group) =>
          group.handle("refresh", () => Effect.void)
        );

        const client = yield* HttpApiTest.groups(api, ["actions"]).pipe(
          Effect.provide(Layer.mergeAll(handlers, HttpServer.layerServices))
        );

        const utils = createHttpApiQueryUtils(api, {
          client,
          keyPrefix: ["test"],
        });

        const queryClient = yield* makeQueryClient();

        // oxlint-disable-next-line anti-slop/no-known-value-widening
        const replacement: object = {
          queryKey: ["replacement"],
          queryFn: () => "replacement",
        };

        const options = utils.refresh.infiniteOptions({
          initialPageParam: 0,
          getNextPageParam: (_last, _pages, page) =>
            page < 1 ? page + 1 : undefined,
          staleTime: Infinity,
          meta: { label: "refresh" },
          ...replacement,
        });

        expect(options.queryKey).toStrictEqual(utils.refresh.infiniteKey());
        expect(options).not.toHaveProperty("queryKeyHashFn");
        expect(options).toMatchObject({
          staleTime: Infinity,
          meta: { label: "refresh" },
        });
        expect(
          yield* Effect.promise(
            async () =>
              await queryClient.infiniteQuery({ ...options, pages: 2 })
          )
        ).toStrictEqual({
          pages: [null, null],
          pageParams: [0, 1],
        });
      })
  );
});
