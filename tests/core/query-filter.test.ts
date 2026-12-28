import { describe, expect, it } from "@effect/vitest";
import { hashKey, partialMatchKey, QueryClient } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpStatus from "effect/http/HttpStatus";
import * as Predicate from "effect/Predicate";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import { vi } from "vite-plus/test";

import {
  createHttpApiQueryUtils,
  createRpcQueryUtils,
} from "#effect-api-query";
import { createQueryFilter } from "#effect-api-query/advanced";

import { makeRpcTestClient, makeUnusedRpcClient } from "../fixtures/effect-rpc";
import { makeUnusedHttpClient } from "../fixtures/http-client";
import { makeQueryClient } from "../fixtures/query-cache";

const ReadLocalized = Rpc.make("read", {
  payload: {
    id: Schema.FiniteFromString,
    locale: Schema.String.pipe(
      Schema.withConstructorDefault(Effect.succeed("en"))
    ),
  },
  success: Schema.String,
});

const localizedGroup = RpcGroup.make(ReadLocalized);

const encodeUserId = (id: number) => ({
  id: Schema.encodeSync(Schema.FiniteFromString)(id),
});

const localizedKeys = createRpcQueryUtils(localizedGroup, {
  client: makeUnusedRpcClient(localizedGroup),
  keyPrefix: ["filters"],
}).read;

const localizedUserFilter = createQueryFilter(
  localizedKeys,
  "query",
  encodeUserId
);

describe("query filters", () => {
  it("rejects an input that cannot narrow the filter", () => {
    const input = { id: 1 };
    // @ts-expect-error Runtime validation rejects an input without a view.
    expect(() => localizedKeys.queryFilter({ input })).toThrow(
      new TypeError("queryFilter input requires a view")
    );

    const branch = createRpcQueryUtils(localizedGroup, {
      client: makeUnusedRpcClient(localizedGroup),
    });

    // @ts-expect-error Runtime validation rejects an input on a branch.
    expect(() => branch.queryFilter({ input })).toThrow(
      new TypeError("queryFilter input requires a leaf")
    );

    for (const node of [branch, localizedKeys]) {
      // @ts-expect-error The types leave no room for an input here.
      expect(node.queryFilter({ input: undefined }).queryKey).toStrictEqual(
        node.key()
      );
    }

    const inputless = createRpcQueryUtils(
      RpcGroup.make(Rpc.make("list", { success: Schema.String })),
      { client: makeUnusedRpcClient(localizedGroup) }
    ).list;

    // @ts-expect-error Runtime validation rejects an input that the leaf does not take.
    expect(() => inputless.queryFilter({ view: "query", input })).toThrow(
      new TypeError("queryFilter input requires an operation with input")
    );
  });

  it.prop(
    "matches a partial user filter against every locale of that user and no other user",
    {
      input: ReadLocalized.payloadSchema,
      otherId: ReadLocalized.payloadSchema.fields.id,
    },
    ({ input, otherId }) => {
      const key = localizedKeys.queryKey({ input });
      expect({
        same: partialMatchKey(key, localizedUserFilter(input.id).queryKey),
        other: partialMatchKey(key, localizedUserFilter(otherId).queryKey),
      }).toStrictEqual({ same: true, other: Object.is(input.id, otherId) });
    }
  );

  it("keeps HTTP view and request containers separate while applying native conditions", () => {
    const api = HttpApi.make("filters").add(
      HttpApiGroup.make("users").add(
        HttpApiEndpoint.get("read", "/:id", {
          params: { id: Schema.FiniteFromString },
          headers: { "X-Locale": Schema.String },
          success: Schema.String,
        })
      )
    );

    const http = createHttpApiQueryUtils(api, {
      client: Effect.runSync(makeUnusedHttpClient(api)),
      keyPrefix: ["filters"],
    });

    const input = { params: { id: 1 }, headers: { "X-Locale": "en" } };
    const queryClient = new QueryClient();
    queryClient.setQueryData(http.users.read.queryKey({ input }), "one");
    queryClient.setQueryData(http.users.read.metadataKey({ input }), {
      data: "one",
      status: HttpStatus.fromLiteral("OK"),
      headers: {},
    });

    const locale = createQueryFilter(
      http.users.read,
      "query",
      (language: string) => ({
        headers: { "x-locale": language },
      })
    );

    expect(
      queryClient.getQueryCache().findAll(locale("en", { type: "inactive" }))
    ).toHaveLength(1);
    expect(queryClient.getQueryCache().findAll(locale("fr"))).toHaveLength(0);
    const metadata = http.users.read.queryFilter({ view: "metadata", input });
    expect(queryClient.getQueryCache().findAll(metadata)).toHaveLength(1);
    queryClient.clear();
  });

  it("matches literal HTTP paths without constructing leaves", () => {
    const api = HttpApi.make("filters").add(
      HttpApiGroup.make("users.v1").add(
        HttpApiEndpoint.get("read.one", "/read", { success: Schema.String })
      ),
      HttpApiGroup.make("health", { topLevel: true }).add(
        HttpApiEndpoint.get("ping", "/ping", { success: Schema.String })
      )
    );

    const http = createHttpApiQueryUtils(api, {
      client: Effect.runSync(makeUnusedHttpClient(api)),
    });

    const queryClient = new QueryClient();
    const branch = http["users.v1"];

    const read = [
      "effect-api-query:v2:[]",
      "http",
      "filters",
      "users.v1",
      "read.one",
      null,
      "query",
    ];

    const metadata = [
      "effect-api-query:v2:[]",
      "http",
      "filters",
      "users.v1",
      "read.one",
      null,
      "metadata",
    ];

    const topLevel = [
      "effect-api-query:v2:[]",
      "http",
      "filters",
      "ping",
      null,
      "query",
    ];

    const unrelated = [
      "effect-api-query:v2:[]",
      "http",
      "filters",
      "users.v1",
      "unknown",
      null,
      "query",
    ];

    queryClient.setQueryData(read, "read");
    queryClient.setQueryData(metadata, "metadata");
    queryClient.setQueryData(topLevel, "top-level");
    queryClient.setQueryData(unrelated, "unrelated");

    const freeze = vi.spyOn(Object, "freeze");

    const frozenLeaves = () =>
      freeze.mock.calls.filter(([value]) =>
        Predicate.hasProperty(value, "queryOptions")
      );

    try {
      expect({
        branchView: queryClient.getQueriesData(
          branch.queryFilter({ view: "query" })
        ),
        rootView: queryClient.getQueriesData(
          http.queryFilter({ view: "query" })
        ),
        allViews: queryClient.getQueriesData(http.queryFilter()).length,
        frozenLeaves: frozenLeaves().length,
      }).toStrictEqual({
        branchView: [[read, "read"]],
        rootView: [
          [read, "read"],
          [topLevel, "top-level"],
        ],
        allViews: 4,
        frozenLeaves: 0,
      });
      expect(branch["read.one"].queryKey()).toStrictEqual(read);
      expect(frozenLeaves()).toHaveLength(1);
    } finally {
      freeze.mockRestore();
      queryClient.clear();
    }
  });

  it.effect(
    "supports custom key projections and copies filter values before cache matching",
    () =>
      Effect.gen(function* copiesCustomFilterProjection() {
        const group = RpcGroup.make(
          Rpc.make("read", {
            payload: { id: Schema.Int, locale: Schema.String },
            success: Schema.Int,
          })
        );

        const client = yield* makeRpcTestClient(group, {
          read: ({ id }) => Effect.succeed(id),
        });

        const rpc = createRpcQueryUtils(group, {
          client,
          keyPrefix: ["filters"],
          keyEncoders: {
            read: ({ id, locale }) => ({ entity: { id }, locale }),
          },
        });

        const projection = { entity: { id: 1 } };

        const filter = createQueryFilter(
          rpc.read,
          "query",
          (_input: null) => projection
        )(null);

        projection.entity.id = 2;
        const queryClient = new QueryClient();
        queryClient.setQueryData(
          rpc.read.queryKey({ input: { id: 1, locale: "en" } }),
          1
        );
        expect(queryClient.getQueryCache().findAll(filter)).toHaveLength(1);
        expect(Object.isFrozen(filter.queryKey)).toBe(true);
        expect(Object.isFrozen(filter.queryKey?.at(-1))).toBe(true);
        queryClient.clear();
      })
  );

  it.effect(
    "isolates structured RPC and HTTP namespaces in native cache operations",
    () =>
      Effect.gen(function* isolateStructuredNamespaces() {
        const group = RpcGroup.make(
          Rpc.make("users.read", { success: Schema.String })
        );

        const rpcClient = yield* makeRpcTestClient(group, {
          "users.read": () => Effect.succeed("read"),
        });

        const api = HttpApi.make("directory").add(
          HttpApiGroup.make("users").add(
            HttpApiEndpoint.get("read", "/read", { success: Schema.String })
          )
        );

        const httpClient = yield* makeUnusedHttpClient(api);
        const keyPrefix = [{ scope: "directory" }, ["reader"]] as const;

        const withExtraField = [
          { scope: "directory", locale: "en" },
          ["reader"],
        ] as const;

        const withExtraElement = [
          { scope: "directory" },
          ["reader", "writer"],
        ] as const;

        const withExtraSegment = [...keyPrefix, "local"] as const;

        const rpc = createRpcQueryUtils(group, {
          client: rpcClient,
          keyPrefix,
        });

        const http = createHttpApiQueryUtils(api, {
          client: httpClient,
          keyPrefix,
        });

        const foreign = [
          createRpcQueryUtils(group, {
            client: rpcClient,
            keyPrefix: withExtraField,
          }),
          createRpcQueryUtils(group, {
            client: rpcClient,
            keyPrefix: withExtraElement,
          }),
          createRpcQueryUtils(group, {
            client: rpcClient,
            keyPrefix: withExtraSegment,
          }),
          createRpcQueryUtils(group, { client: rpcClient }),
          createHttpApiQueryUtils(api, {
            client: httpClient,
            keyPrefix: withExtraField,
          }),
          createHttpApiQueryUtils(api, {
            client: httpClient,
            keyPrefix: withExtraElement,
          }),
          createHttpApiQueryUtils(api, {
            client: httpClient,
            keyPrefix: withExtraSegment,
          }),
          createHttpApiQueryUtils(api, { client: httpClient }),
        ].map((tree) => tree.users.read.queryKey());

        const client = yield* makeQueryClient();

        for (const key of foreign) {
          client.setQueryData(key, "foreign");
        }

        for (const tree of [rpc, http]) {
          const key = tree.users.read.queryKey();
          const descendant = [...tree.users.key(), "local", "entry"];
          client.setQueryData(key, "selected");
          client.setQueryData(descendant, "descendant");

          expect({
            root: client.getQueriesData(tree.queryFilter()),
            nativeConditions: client.getQueriesData(
              tree.users.queryFilter({
                type: "inactive",
                fetchStatus: "idle",
                predicate: (query) => query.state.data === "selected",
              })
            ),
            exact: client.getQueriesData(
              tree.users.queryFilter({ exact: true })
            ),
            view: client.getQueriesData(
              tree.users.queryFilter({ view: "query" })
            ),
          }).toStrictEqual({
            root: [
              [key, "selected"],
              [descendant, "descendant"],
            ],
            nativeConditions: [[key, "selected"]],
            exact: [],
            view: [[key, "selected"]],
          });

          client.setQueryDefaults(tree.key(), { staleTime: 1000 });
          expect({
            selected: client.getQueryDefaults(key).staleTime,
            foreign: foreign.every(
              (other) => client.getQueryDefaults(other).staleTime === undefined
            ),
          }).toStrictEqual({
            selected: 1000,
            foreign: true,
          });
          expect(
            client.setQueriesData(tree.users.queryFilter(), () => "updated")
          ).toStrictEqual([
            [key, "updated"],
            [descendant, "updated"],
          ]);
          client.removeQueries(tree.queryFilter());
          expect(client.getQueriesData(tree.queryFilter())).toStrictEqual([]);
        }

        expect(foreign.map((key) => client.getQueryData(key))).toStrictEqual(
          foreign.map(() => "foreign")
        );
      })
  );

  it("checks the actual namespace with a native exact filter and a custom hash", () => {
    const api = HttpApi.make("directory").add(
      HttpApiGroup.make("users").add(
        HttpApiEndpoint.get("read", "/read", { success: Schema.String })
      )
    );

    const httpClient = Effect.runSync(makeUnusedHttpClient(api));

    const current = createHttpApiQueryUtils(api, {
      client: httpClient,
      keyPrefix: ["active"],
    });

    const foreign = createHttpApiQueryUtils(api, {
      client: httpClient,
      keyPrefix: ["archived"],
    });

    const client = new QueryClient({
      defaultOptions: {
        queries: { queryKeyHashFn: ([, adapter]) => hashKey([adapter]) },
      },
    });

    try {
      client.setQueryData(foreign.users.read.queryKey(), "archived");
      const predicate = vi.fn<() => boolean>(() => true);
      expect({
        root: client.getQueriesData(
          current.queryFilter({ exact: true, predicate })
        ),
        branch: client.getQueriesData(
          current.users.queryFilter({ exact: true, predicate })
        ),
        predicate: predicate.mock.calls.length,
      }).toStrictEqual({ root: [], branch: [], predicate: 0 });
    } finally {
      client.clear();
    }
  });
});
