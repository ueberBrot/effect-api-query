import { describe, it } from "@effect/vitest";
import { dehydrate, hydrate } from "@tanstack/query-core";
import type { QueryKey } from "@tanstack/query-core";
import * as Context from "effect/Context";
import * as Mac from "effect/crypto/Mac";
import * as Effect from "effect/Effect";
import * as Sse from "effect/encoding/Sse";
import * as Function from "effect/Function";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as HttpStatus from "effect/http/HttpStatus";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import * as SchemaParser from "effect/SchemaParser";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as Stream from "effect/Stream";
import { expect, vi } from "vite-plus/test";

import {
  createContractHydrationRegistry,
  createHttpApiQueryUtils,
  createRpcQueryUtils,
  HydrationCodecError,
} from "#effect-api-query";
import type { HydrationRegistry } from "#effect-api-query";
import {
  createHydrationRegistry,
  queryViewCodec,
} from "#effect-api-query/advanced";

import { captureThrown } from "../fixtures/async.ts";
import {
  makeRpcTestClient,
  makeUnusedRpcClient,
} from "../fixtures/effect-rpc.ts";
import { Holder } from "../fixtures/holder.ts";
import {
  makeStubHttpClient,
  makeUnusedHttpClient,
} from "../fixtures/http-client.ts";
import { parseSnapshot, roundTripJson } from "../fixtures/hydration.ts";
import { LabeledAccount } from "../fixtures/labeled-account.ts";
import { OwnedHolder } from "../fixtures/owned-holder.ts";
import { makeQueryClient } from "../fixtures/query-cache";
import { Profile } from "../types/docs-hydration-rich.ts";
import { Cursor } from "../types/docs-hydration-views.ts";

type QueryView = NonNullable<HydrationCodecError["view"]>;

const rpcKey = (tag: string, view: QueryView = "query") => [
  "effect-api-query:v2:[]",
  "rpc",
  ...tag.split("."),
  null,
  view,
];

const httpKey = (api: string, path: string, view: QueryView = "query") => [
  "effect-api-query:v2:[]",
  "http",
  api,
  ...path.split("."),
  null,
  view,
];

const restoreQueries = Effect.fnUntraced(function* restoreQueries(
  registry: HydrationRegistry,
  entries: readonly (readonly [QueryKey, unknown])[]
) {
  const server = yield* makeQueryClient();
  const browser = yield* makeQueryClient();

  for (const [key, data] of entries) {
    server.setQueryData(key, data);
  }

  yield* roundTripJson(registry, server, browser);

  return entries.map(([key]) => browser.getQueryData(key));
});

const describeError = (create: () => HydrationRegistry) => {
  const { code, path, view } = captureThrown(HydrationCodecError, create);

  return { code, path, view };
};

const profile = new Profile({
  name: "Ada",
  credits: 23n,
  avatar: new Uint8Array([0, 128, 255]),
});

const DiagnosticEvent = Schema.Struct({
  __effectApiQueryHydration: Schema.Literal("undefined"),
});

const diagnosticEvent = DiagnosticEvent.make({
  __effectApiQueryHydration: "undefined",
});

class DecodeSvc extends Context.Service<DecodeSvc, { readonly tag: string }>()(
  "ComposeDecodeSvc"
) {}

const ServiceString = Schema.String.pipe(
  Schema.middlewareDecoding((decode) => DecodeSvc.pipe(Effect.andThen(decode)))
);

const Member = Schema.Union([Schema.BigInt, Schema.String]);

const Nested = Schema.Struct({
  optional: Schema.optionalKey(Member),
  values: Schema.Array(Member),
  dictionary: Schema.Record(Schema.String, Member),
  json: Schema.Json,
  jsonObject: Schema.JsonObject,
});

const nestedGroup = RpcGroup.make(Rpc.make("read", { success: Nested }));

const viaJson = (value: Schema.Json) =>
  Schema.decodeSync(Schema.fromJsonString(Schema.Json))(JSON.stringify(value));

const RpcMember = Schema.Union([
  ...Member.members,
  Schema.Undefined,
  Schema.Null,
]);

const TransformedMember = Member.pipe(
  Schema.decodeTo(
    Schema.Struct({ value: Member }),
    SchemaTransformation.transform({
      decode: (value) => ({ value }),
      encode: ({ value }) => value,
    })
  )
);

const unionGroup = RpcGroup.make(
  Rpc.make("read", { success: RpcMember }),
  Rpc.make("watch", { success: RpcMember, stream: true })
);

const unionApi = HttpApi.make("unions").add(
  HttpApiGroup.make("values").add(
    HttpApiEndpoint.get("single", "/single", { success: Member }),
    HttpApiEndpoint.get("multiple", "/multiple", {
      success: [Member, HttpApiSchema.status("Created")(Schema.Boolean)],
    }),
    HttpApiEndpoint.get("ndjson", "/ndjson", {
      success: HttpApiSchema.StreamNdjson({ schema: Member }),
    }),
    HttpApiEndpoint.get("wrapped", "/wrapped", {
      success: HttpApiSchema.WithHeaders(
        HttpApiSchema.StreamSse({ data: Member }),
        { "x-stream-id": Schema.String }
      ),
    }),
    HttpApiEndpoint.get("transformed", "/transformed", {
      success: HttpApiSchema.StreamSse({ data: TransformedMember }),
    })
  )
);

const unionRpc = createRpcQueryUtils(unionGroup, {
  client: makeUnusedRpcClient(unionGroup),
});

const unionHttp = createHttpApiQueryUtils(unionApi, {
  client: Effect.runSync(makeUnusedHttpClient(unionApi)),
}).values;

const unionRegistry = createHydrationRegistry([
  createContractHydrationRegistry(unionGroup),
  createContractHydrationRegistry(unionApi, {
    views: { metadata: { headers: ["content-type"] } },
  }),
]);

const memberMetadata = (data: typeof Member.Type) => ({
  data,
  status: HttpStatus.fromLiteral("OK"),
  headers: {},
});

const opaqueBrand = Symbol("OpaqueBox");

interface OpaqueBox {
  readonly [opaqueBrand]: true;
  readonly secret: string;
}

const makeOpaqueBox = (secret: string): OpaqueBox => ({
  [opaqueBrand]: true,
  secret,
});

const isOpaqueBox = (value: unknown): value is OpaqueBox =>
  Predicate.isObject(value) && value[opaqueBrand] === true;

describe("createContractHydrationRegistry — RPC contracts", () => {
  it.effect.prop(
    "restores generated nested union and JSON values after a JSON round trip",
    { generated: Nested, count: Schema.BigInt },
    ({ generated, count }) =>
      Effect.gen(function* roundTripsGeneratedNestedValues() {
        const value = Nested.make({
          ...generated,
          values: [...generated.values, count, String(count)],
          dictionary: { ...generated.dictionary, count, text: String(count) },
        });

        const [restored] = yield* restoreQueries(
          createContractHydrationRegistry(nestedGroup),
          [[rpcKey("read"), value]]
        );

        expect(restored).toStrictEqual({
          ...structuredClone(value),
          json: viaJson(value.json),
          jsonObject: viaJson(value.jsonObject),
        });
      }),
    { arbitrary: { runs: 50 } }
  );

  it("rejects unrestricted Any before serializing a stream", () => {
    const group = RpcGroup.make(
      Rpc.make("watch", { success: Schema.Any, stream: true })
    );

    expect(() => createContractHydrationRegistry(group)).toThrow(
      expect.objectContaining({ code: "UnencodableSchema", path: "watch" })
    );
  });

  it.effect(
    "round-trips unary, void, optional, infinite, live, and streamed RPC views with default empty keyPrefix",
    () =>
      Effect.gen(function* roundTripsRpcViews() {
        const OptionalName: Schema.Codec<string | undefined> = Schema.suspend(
          () => Schema.Union([Schema.String, Schema.Undefined, OptionalName])
        );

        const group = RpcGroup.make(
          Rpc.make("users.read", {
            payload: { id: Schema.Int },
            success: Profile,
          }),
          Rpc.make("health.ping", { success: Schema.Void }),
          Rpc.make("users.optional", {
            payload: { id: Schema.Int },
            success: OptionalName,
          }),
          Rpc.make("events.watch", {
            success: Schema.Union([
              Profile,
              Schema.Undefined,
              Schema.Null,
              DiagnosticEvent,
            ]),
            stream: true,
          })
        );

        const client = yield* makeRpcTestClient(group, {
          "users.read": () => Effect.succeed(profile),
          "health.ping": () => Effect.void,
          "users.optional": ({ id }) =>
            Effect.succeed(id === 1 ? undefined : "Ada"),
          "events.watch": () =>
            Stream.fromIterable([profile, diagnosticEvent, undefined, null]),
        });

        const rpc = createRpcQueryUtils(group, { client });

        const registry = createContractHydrationRegistry(group, {
          paths: {
            "users.read": {
              infinite: { pageParam: Cursor },
            },
          },
        });

        const server = yield* makeQueryClient();
        const browser = yield* makeQueryClient();

        const readOpts = rpc.users.read.queryOptions({
          input: { id: 1 },
          staleTime: Infinity,
        });

        const pingOpts = rpc.health.ping.queryOptions({
          staleTime: Infinity,
        });

        const optOpts = rpc.users.optional.queryOptions({
          input: { id: 1 },
          staleTime: Infinity,
        });

        const namedOpts = rpc.users.optional.queryOptions({
          input: { id: 2 },
          staleTime: Infinity,
        });

        const infOpts = rpc.users.read.infiniteOptions({
          initialPageParam: new Cursor({ offset: 0n }),
          input: (cursor) => ({ id: Number(cursor.offset) }),
          getNextPageParam: () => null,
          staleTime: Infinity,
        });

        const streamedOpts = rpc.events.watch.streamedOptions({
          maxChunks: "unbounded",
          staleTime: Infinity,
        });

        const liveOpts = rpc.events.watch.liveOptions({
          staleTime: Infinity,
        });

        yield* Effect.promise(async () => {
          await server.query(readOpts);
          await server.query(pingOpts);
          await server.query(optOpts);
          await server.query(namedOpts);
          await server.infiniteQuery(infOpts);
          await server.query(streamedOpts);
          await server.query(liveOpts);
        });

        yield* roundTripJson(registry, server, browser);

        const restoredRead = browser.getQueryData(readOpts.queryKey);
        const restoredPages = browser.getQueryData(infOpts.queryKey);

        /* oxlint-disable typescript/no-unsafe-assignment */
        expect({
          read: restoredRead,
          credits: restoredRead?.credits,
          avatar: restoredRead?.avatar,
          ping: browser.getQueryData(pingOpts.queryKey),
          optional: browser.getQueryData(optOpts.queryKey),
          named: browser.getQueryData(namedOpts.queryKey),
          page: restoredPages?.pages[0],
          cursor: restoredPages?.pageParams[0],
          offset: restoredPages?.pageParams[0]?.offset,
          streamed: browser.getQueryData(streamedOpts.queryKey),
          live: browser.getQueryData(liveOpts.queryKey),
        }).toStrictEqual({
          read: expect.any(Profile),
          credits: 23n,
          avatar: new Uint8Array([0, 128, 255]),
          ping: null,
          optional: null,
          named: "Ada",
          page: expect.any(Profile),
          cursor: expect.any(Cursor),
          offset: 0n,
          streamed: [expect.any(Profile), diagnosticEvent, undefined, null],
          live: null,
        });
        /* oxlint-enable typescript/no-unsafe-assignment */
      })
  );

  it.effect(
    "supports keyPrefix, top-level views toggles, per-path false opt-outs, and custom query override inheritance into infinite.page",
    () =>
      Effect.gen(function* supportsRpcOptionsAndOverrides() {
        const CustomString = Schema.String.pipe(
          Schema.decodeTo(
            Schema.String,
            SchemaTransformation.transform({
              decode: (value) => value.replace(/^custom:/u, ""),
              encode: (value) => `custom:${value}`,
            })
          )
        );

        const group = RpcGroup.make(
          Rpc.make("items.get", { success: Schema.String }),
          Rpc.make("items.skip", { success: Schema.String }),
          Rpc.make("events.feed", { success: Schema.String, stream: true })
        );

        const rpc = createRpcQueryUtils(group, {
          client: makeUnusedRpcClient(group),
          keyPrefix: ["tenant-a"],
        });

        const registry = createContractHydrationRegistry(group, {
          keyPrefix: ["tenant-a"],
          views: { streamed: false },
          paths: {
            "items.get": {
              query: CustomString,
              infinite: { pageParam: Schema.Int },
            },
            "items.skip": false,
          },
        });

        expect({
          query: registry.matches(rpc.items.get.queryKey()),
          infinite: registry.matches(rpc.items.get.infiniteKey()),
          skipped: registry.matches(rpc.items.skip.queryKey()),
          live: registry.matches(rpc.events.feed.liveKey()),
          streamed: registry.matches(
            rpc.events.feed.streamedKey({ maxChunks: 5 })
          ),
        }).toStrictEqual({
          query: true,
          infinite: true,
          skipped: false,
          live: true,
          streamed: false,
        });

        const server = yield* makeQueryClient();
        const browser = yield* makeQueryClient();
        const infiniteKey = rpc.items.get.infiniteKey();
        server.setQueryData(infiniteKey, {
          pages: ["hello"],
          pageParams: [1],
        });
        const snapshot = dehydrate(server);
        const encoded = yield* registry.encodeQueries(snapshot.queries);
        const decoded = yield* registry.decodeQueries(encoded);
        hydrate(browser, { ...snapshot, queries: decoded });
        expect({
          encoded: encoded[0]?.state.data,
          decoded: browser.getQueryData(infiniteKey),
        }).toStrictEqual({
          encoded: { pages: ["custom:hello"], pageParams: [1] },
          decoded: { pages: ["hello"], pageParams: [1] },
        });
      })
  );
});

it.effect.prop(
  "restores the generated union member from every RPC and HTTP view",
  { count: Schema.BigInt, text: Schema.String },
  ({ count, text }) =>
    Effect.gen(function* restoresUnionMembers() {
      const members = [count, String(count), text];
      const policy = { maxChunks: "unbounded" } as const;
      const { read, watch } = unionRpc;
      const { single, multiple, ndjson, wrapped, transformed } = unionHttp;

      const withHeaders = (body: typeof Member.Type) =>
        HttpApiSchema.withHeaders({ body, headers: { "x-stream-id": text } });

      for (const member of [...members, undefined, null]) {
        const entries = [
          [read.queryKey(), member],
          [watch.liveKey(), member],
          [watch.streamedKey(policy), [...members, undefined, null]],
        ] as const;

        expect(yield* restoreQueries(unionRegistry, entries)).toStrictEqual(
          entries.map(([, data]) => data)
        );
      }

      for (const member of members) {
        const entries = [
          [single.queryKey(), member],
          [multiple.queryKey(), member],
          [single.metadataKey(), memberMetadata(member)],
          [multiple.metadataKey(), memberMetadata(member)],
          [ndjson.liveKey(), member],
          [ndjson.streamedKey(policy), members],
          [wrapped.liveKey(), withHeaders(member)],
          [wrapped.streamedKey(policy), members.map(withHeaders)],
          [transformed.liveKey(), { value: member }],
          [
            transformed.streamedKey(policy),
            members.map((value) => ({ value })),
          ],
        ] as const;

        expect(yield* restoreQueries(unionRegistry, entries)).toStrictEqual(
          entries.map(([, data]) => data)
        );
      }
    }),
  { arbitrary: { runs: 50 } }
);

const WireMember = Schema.Union([Schema.BigIntFromString, Schema.String]);

const Containers = Schema.Struct({
  rest: Schema.StructWithRest(Schema.Struct({ id: Schema.String }), [
    Schema.Record(Schema.String, WireMember),
  ]),
  option: Schema.Option(WireMember),
  map: Schema.ReadonlyMap(Schema.String, WireMember),
  holder: Schema.Struct({ id: Schema.BigIntFromString }).pipe(
    Schema.decodeTo(Holder)
  ),
  overlap: Schema.Union([
    Schema.Struct({ id: Schema.String }),
    Schema.Struct({ id: Schema.String, owner: Holder }),
  ]),
  nested: Schema.Union([
    Schema.Union([Schema.Void, Schema.Struct({ text: Schema.String })]),
    Schema.Struct({ at: Schema.Date }),
  ]),
});

const containersGroup = RpcGroup.make(
  Rpc.make("read", { success: Schema.UndefinedOr(Containers) }),
  Rpc.make("watch", { success: Schema.UndefinedOr(Containers), stream: true })
);

it.effect.prop(
  "restores a union member inside every container of every RPC view",
  { count: Schema.BigInt },
  ({ count }) =>
    Effect.gen(function* restoresContainedMembers() {
      const holder = new Holder({ id: count });

      const values = [count, String(count)].map(
        (member): typeof Containers.Type => ({
          rest: { id: holder.label, member },
          option: Option.some(member),
          map: new Map([["member", member]]),
          holder,
          overlap: { id: "1", owner: holder },
          nested: { at: new Date(0) },
        })
      );

      for (const value of values) {
        const entries = [
          [rpcKey("read"), value],
          [rpcKey("watch", "live"), value],
          [rpcKey("watch", "streamed"), [...values, undefined]],
        ] as const;

        expect(
          yield* restoreQueries(
            createContractHydrationRegistry(containersGroup),
            entries
          )
        ).toStrictEqual(entries.map(([, data]) => data));
      }
    }),
  { arbitrary: { runs: 50 } }
);

interface Tree {
  readonly children: readonly Tree[];
  readonly kind: string;
}

it.effect("restores a deep recursive union with a late discriminator", () =>
  Effect.gen(function* restoresDeepTree() {
    const Node: Schema.Codec<Tree> = Schema.suspend(() =>
      Schema.Union(
        ["a", "b", "c", "d"].map((kind) =>
          Schema.Struct({
            children: Schema.Array(Node),
            kind: Schema.Literal(kind),
          })
        )
      )
    );

    let tree: Tree = { children: [], kind: "d" };

    for (let depth = 0; depth < 40; depth += 1) {
      tree = { children: [tree], kind: "d" };
    }

    const group = RpcGroup.make(Rpc.make("read", { success: Node }));

    expect(
      yield* restoreQueries(createContractHydrationRegistry(group), [
        [rpcKey("read"), tree],
      ])
    ).toStrictEqual([tree]);
  })
);

it.effect("checks a restored union value against the union's own checks", () =>
  Effect.gen(function* checksRestoredUnion() {
    const Checked = Member.check(Schema.makeFilter((value) => value !== "bad"));
    const group = RpcGroup.make(Rpc.make("read", { success: Checked }));
    const registry = createContractHydrationRegistry(group);
    const server = yield* makeQueryClient();
    server.setQueryData(rpcKey("read"), "good");
    const encoded = yield* registry.encodeQueries(dehydrate(server).queries);

    const { queries } = parseSnapshot(
      JSON.stringify({ queries: encoded }).replace("good", "bad")
    );

    const exit = yield* Effect.exit(registry.decodeQueries(queries));
    expect(exit._tag).toBe("Failure");
  })
);

it.effect(
  "restores a class although a struct before it has the same keys",
  () =>
    Effect.gen(function* restoresClassOverStruct() {
      const value = new Holder({ id: 1n });

      const registry = createContractHydrationRegistry(
        RpcGroup.make(
          Rpc.make("read", {
            success: Schema.Union([
              Schema.Struct({ id: Schema.BigInt, label: Schema.String }),
              Holder,
            ]),
          })
        )
      );

      expect(
        yield* restoreQueries(registry, [[rpcKey("read"), value]])
      ).toStrictEqual([value]);
    })
);

it.effect("restores a subclass that its base class also accepts", () =>
  Effect.gen(function* restoresSubclass() {
    const value = new OwnedHolder({ id: 1n, owner: "ada" });

    const group = RpcGroup.make(
      Rpc.make("read", { success: Schema.Union([Holder, OwnedHolder]) }),
      Rpc.make("nested", {
        success: Schema.Union([
          Schema.Struct({ holders: Schema.Array(Holder) }),
          Schema.Struct({ holders: Schema.Array(OwnedHolder) }),
        ]),
      })
    );

    const api = HttpApi.make("subclass").add(
      HttpApiGroup.make("items").add(
        HttpApiEndpoint.get("read", "/read", {
          success: [Holder, HttpApiSchema.status("Created")(OwnedHolder)],
        })
      )
    );

    for (const [registry, key] of [
      [createContractHydrationRegistry(group), rpcKey("read")],
      [createContractHydrationRegistry(api), httpKey("subclass", "items.read")],
    ] as const) {
      for (const cached of [value, new Holder({ id: 1n })]) {
        const restored = yield* restoreQueries(registry, [[key, cached]]);
        expect(restored).toStrictEqual([cached]);
      }
    }

    const nested = { holders: [value] };

    expect(
      yield* restoreQueries(createContractHydrationRegistry(group), [
        [rpcKey("nested"), nested],
      ])
    ).toStrictEqual([nested]);
  })
);

it.effect("names the field when no union member accepts a value", () =>
  Effect.gen(function* namesMismatchedField() {
    const success = Schema.Union([Schema.Struct({ id: Schema.Int }), Member]);
    const group = RpcGroup.make(Rpc.make("read", { success }));
    const server = yield* makeQueryClient();
    server.setQueryData(rpcKey("read"), { id: "1" });

    const error = yield* Effect.flip(
      createContractHydrationRegistry(group).encodeQueries(
        dehydrate(server).queries
      )
    );

    expect(error.message).toContain('at ["id"]');
  })
);

describe("createContractHydrationRegistry — HTTP contracts", () => {
  it.effect("restores each of two successes that both carry headers", () =>
    Effect.gen(function* restoresHeaderSuccesses() {
      const Found = Schema.Struct({ id: Schema.BigInt });
      const Made = Schema.Struct({ at: Schema.Date });
      const headers = { "x-id": Schema.FiniteFromString };

      const api = HttpApi.make("headers").add(
        HttpApiGroup.make("items").add(
          HttpApiEndpoint.get("read", "/read", {
            success: [
              HttpApiSchema.WithHeaders(Found, headers),
              HttpApiSchema.WithHeaders(
                HttpApiSchema.status("Created")(Made),
                headers
              ),
            ],
          })
        )
      );

      const registry = createContractHydrationRegistry(api);

      for (const body of [{ id: 1n }, { at: new Date(0) }]) {
        const value = HttpApiSchema.withHeaders({
          body,
          headers: { "x-id": 7 },
        });

        expect(
          yield* restoreQueries(registry, [
            [httpKey("headers", "items.read"), value],
          ])
        ).toStrictEqual([value]);
      }
    })
  );

  it("rejects an opaque asNoContent value inside a union", () => {
    const api = HttpApi.make("bodyless").add(
      HttpApiGroup.make("items").add(
        HttpApiEndpoint.get("read", "/read", {
          success: Schema.Union([
            Schema.declare(isOpaqueBox).pipe(
              HttpApiSchema.asNoContent({
                decode: () => makeOpaqueBox("factory"),
              })
            ),
            Schema.String,
          ]),
        })
      )
    );

    expect(() => createContractHydrationRegistry(api)).toThrow(
      expect.objectContaining({ code: "UnencodableSchema" })
    );
  });

  it.effect(
    "preserves overlapping HTTP success shapes in query and metadata data",
    () =>
      Effect.gen(function* preservesOverlappingHttpSuccesses() {
        const api = HttpApi.make("overlapping").add(
          HttpApiGroup.make("values").add(
            HttpApiEndpoint.get("read", "/value", {
              success: [
                HttpApiSchema.status("OK")(Schema.Struct({ id: Schema.Int })),
                HttpApiSchema.status("Created")(
                  Schema.Struct({ id: Schema.Int, flag: Schema.Boolean })
                ),
              ],
            })
          )
        );

        const client = yield* makeStubHttpClient(api, () =>
          Response.json(
            { id: 1, flag: true },
            { status: HttpStatus.fromLiteral("Created") }
          )
        );

        const { read } = createHttpApiQueryUtils(api, { client }).values;
        const query = read.queryOptions();
        const metadata = read.metadataOptions();
        const server = yield* makeQueryClient();
        const browser = yield* makeQueryClient();

        const queryData = yield* Effect.promise(
          async () => await server.query(query)
        );

        const metadataData = yield* Effect.promise(
          async () => await server.query(metadata)
        );

        yield* roundTripJson(
          createContractHydrationRegistry(api, {
            views: { metadata: { headers: ["content-type"] } },
          }),
          server,
          browser
        );
        expect(queryData).toStrictEqual({ id: 1, flag: true });
        expect(metadataData.status).toBe(HttpStatus.fromLiteral("Created"));
        expect({
          data: browser.getQueryData(query.queryKey),
          metadata: browser.getQueryData(metadata.queryKey),
        }).toStrictEqual({ data: queryData, metadata: metadataData });
      })
  );

  it.effect(
    "uses only the HTTP success codecs for the cached metadata status",
    () =>
      Effect.gen(function* usesMetadataStatus() {
        const Unselected = Schema.String.pipe(
          Schema.middlewareEncoding(() => Effect.die("unexpected 200 encoder"))
        );

        const api = HttpApi.make("statuses").add(
          HttpApiGroup.make("values").add(
            HttpApiEndpoint.get("read", "/value", {
              success: [
                Unselected,
                HttpApiSchema.status("Created")(Schema.String),
              ],
            })
          )
        );

        const metadata = {
          data: "created",
          status: HttpStatus.fromLiteral("Created"),
          headers: { etag: "1" },
        };

        const registry = createContractHydrationRegistry(api, {
          views: { metadata: { headers: ["etag"] } },
        });

        expect(
          yield* restoreQueries(registry, [
            [httpKey("statuses", "values.read", "metadata"), metadata],
          ])
        ).toStrictEqual([metadata]);
      })
  );

  it.effect(
    "derives HTTP success codecs without inspecting middleware errors",
    () =>
      Effect.gen(function* ignoresMiddlewareErrors() {
        const detail = Symbol("detail");

        const Authorization = HttpApiMiddleware.Service<never>()(
          "ContractHydration/Authorization",
          { error: Schema.Struct({ [detail]: Schema.String }) }
        );

        const api = HttpApi.make("middleware-errors").add(
          HttpApiGroup.make("values").add(
            HttpApiEndpoint.get("read", "/value", {
              success: [
                Schema.BigInt,
                HttpApiSchema.status("Created")(Schema.String),
              ],
            }).middleware(Authorization)
          )
        );

        const metadata = {
          data: "42",
          status: HttpStatus.fromLiteral("Created"),
          headers: {},
        };

        const registry = createContractHydrationRegistry(api, {
          views: { metadata: { headers: ["content-type"] } },
        });

        expect(
          yield* restoreQueries(registry, [
            [httpKey("middleware-errors", "values.read"), 42n],
            [httpKey("middleware-errors", "values.read", "metadata"), metadata],
          ])
        ).toStrictEqual([42n, metadata]);
      })
  );

  it.effect(
    "round-trips buffered, frozen metadata, Text, FormUrlEncoded, Uint8Array, disableCodecs, WithHeaders, encodeToWithHeaders, and multi-success unions",
    () =>
      Effect.gen(function* roundTripsHttpBufferedEncodings() {
        const ProfileWithEncodedHeaders = Profile.pipe(
          HttpApiSchema.encodeToWithHeaders(
            {
              body: Schema.Struct({
                name: Schema.String,
                avatar: Schema.Uint8Array,
              }),
              headers: { "x-credits": Schema.BigInt },
            },
            {
              decode: ({ body, headers }) =>
                new Profile({
                  name: body.name,
                  credits: headers["x-credits"],
                  avatar: body.avatar,
                }),
              encode: (value) => ({
                body: { name: value.name, avatar: value.avatar },
                headers: { "x-credits": value.credits },
              }),
            }
          )
        );

        const api = HttpApi.make("hydration-http")
          .add(
            HttpApiGroup.make("root", { topLevel: true }).add(
              HttpApiEndpoint.get("ping", "/ping", {
                success: HttpApiSchema.NoContent,
              })
            )
          )
          .add(
            HttpApiGroup.make("data").add(
              HttpApiEndpoint.get("json", "/json", { success: Profile }),
              HttpApiEndpoint.get("text", "/text", {
                success: Schema.String.pipe(HttpApiSchema.asText()),
              }),
              HttpApiEndpoint.get("form", "/form", {
                success: Schema.Struct({
                  page: Schema.FiniteFromString,
                  tag: Schema.String,
                }).pipe(HttpApiSchema.asFormUrlEncoded()),
              }),
              HttpApiEndpoint.get("bytes", "/bytes", {
                success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
              }),
              HttpApiEndpoint.get("raw", "/raw", {
                success: Profile,
                disableCodecs: true,
              }),
              HttpApiEndpoint.get("wrapped", "/wrapped", {
                success: HttpApiSchema.WithHeaders(Profile, {
                  "x-version": Schema.FiniteFromString,
                }),
              }),
              HttpApiEndpoint.get("wrappedEmpty", "/wrapped-empty", {
                success: HttpApiSchema.WithHeaders(HttpApiSchema.NoContent, {
                  "x-etag": Schema.String,
                }),
              }),
              HttpApiEndpoint.get("encodedHeaders", "/encoded-headers", {
                success: ProfileWithEncodedHeaders,
              }),
              HttpApiEndpoint.get("multi", "/multi", {
                success: [
                  HttpApiSchema.NoContent,
                  HttpApiSchema.status("OK")(Profile),
                ],
              }),
              HttpApiEndpoint.post("upload", "/upload", {
                payload: Schema.Struct({ file: Schema.String }).pipe(
                  HttpApiSchema.asMultipart()
                ),
                success: Schema.String,
              }),
              HttpApiEndpoint.get("binaryStream", "/binary-stream", {
                success: HttpApiSchema.StreamUint8Array(),
              }),
              HttpApiEndpoint.get("upgrade", "/upgrade", {
                success: HttpApiSchema.Upgrade({ protocol: "tcp" }),
              })
            )
          );

        const encodedProfile = yield* Schema.encodeEffect(Profile)(profile);
        const noContent = { status: HttpStatus.fromLiteral("NoContent") };

        const responses = new Map<string, () => Response>([
          ["/ping", () => new Response(null, noContent)],
          [
            "/json",
            () =>
              Response.json(encodedProfile, {
                headers: { "x-source": "server" },
              }),
          ],
          ["/raw", () => Response.json(encodedProfile)],
          ["/text", () => new Response("plain text")],
          ["/form", () => new Response(new URLSearchParams("page=4&tag=ok"))],
          ["/bytes", () => new Response(new Uint8Array([1, 2, 3, 255]))],
          [
            "/wrapped",
            () =>
              Response.json(encodedProfile, {
                headers: { "x-version": "9", etag: "v9" },
              }),
          ],
          [
            "/wrapped-empty",
            () =>
              new Response(null, {
                ...noContent,
                headers: { "x-etag": "empty-tag" },
              }),
          ],
          [
            "/encoded-headers",
            () =>
              Response.json(
                { name: encodedProfile.name, avatar: encodedProfile.avatar },
                { headers: { "x-credits": "23" } }
              ),
          ],
          ["/multi", () => Response.json(encodedProfile)],
        ]);

        const client = yield* makeStubHttpClient(
          api,
          (request) =>
            responses.get(new URL(request.url).pathname)?.() ??
            new Response(null, { status: HttpStatus.fromLiteral("NotFound") })
        );

        const http = createHttpApiQueryUtils(api, { client });

        const registry = createContractHydrationRegistry(api, {
          views: { metadata: { headers: ["x-source", "etag"] } },
        });

        const server = yield* makeQueryClient();
        const browser = yield* makeQueryClient();
        yield* Effect.promise(async () => {
          await server.query(http.ping.queryOptions());
          await server.query(http.data.json.queryOptions());
          await server.query(http.data.json.metadataOptions());
          await server.query(http.data.text.queryOptions());
          await server.query(http.data.form.queryOptions());
          await server.query(http.data.bytes.queryOptions());
          await server.query(http.data.raw.queryOptions());
          await server.query(http.data.wrapped.queryOptions());
          await server.query(http.data.wrapped.metadataOptions());
          await server.query(http.data.wrappedEmpty.queryOptions());
          await server.query(http.data.encodedHeaders.queryOptions());
          await server.query(http.data.multi.queryOptions());
        });

        yield* roundTripJson(registry, server, browser);

        const jsonMeta = browser.getQueryData(http.data.json.metadataKey());
        const wrapped = browser.getQueryData(http.data.wrapped.queryKey());

        const wrappedMeta = browser.getQueryData(
          http.data.wrapped.metadataKey()
        );

        const wrappedEmpty = browser.getQueryData(
          http.data.wrappedEmpty.queryKey()
        );

        const encodedHeaders = browser.getQueryData(
          http.data.encodedHeaders.queryKey()
        );

        /* oxlint-disable typescript/no-unsafe-assignment */
        expect({
          uploadMatches: registry.matches(http.data.upload.mutationKey()),
          ping: browser.getQueryData(http.ping.queryKey()),
          json: browser.getQueryData(http.data.json.queryKey()),
          jsonMetaData: jsonMeta?.data,
          jsonMetaStatus: jsonMeta?.status,
          jsonMetaHeader: jsonMeta?.headers["x-source"],
          jsonMetaFrozen: Object.isFrozen(jsonMeta),
          jsonMetaHeadersFrozen: Object.isFrozen(jsonMeta?.headers),
          text: browser.getQueryData(http.data.text.queryKey()),
          form: browser.getQueryData(http.data.form.queryKey()),
          bytes: browser.getQueryData(http.data.bytes.queryKey()),
          raw: browser.getQueryData(http.data.raw.queryKey()),
          wrappedIsBrand: Predicate.hasProperty(
            wrapped,
            HttpApiSchema.WithHeadersValueTypeId
          ),
          wrappedBody: wrapped?.body,
          wrappedVersion: wrapped?.headers["x-version"],
          wrappedMetaBody: wrappedMeta?.data.body,
          wrappedMetaEtag: wrappedMeta?.headers["etag"],
          wrappedMetaFrozen: Object.isFrozen(wrappedMeta),
          wrappedEmptyBrand: Predicate.hasProperty(
            wrappedEmpty,
            HttpApiSchema.WithHeadersValueTypeId
          ),
          wrappedEmptyBody: wrappedEmpty?.body,
          wrappedEmptyEtag: wrappedEmpty?.headers["x-etag"],
          encodedHeaders,
          encodedCredits: encodedHeaders?.credits,
          multi: browser.getQueryData(http.data.multi.queryKey()),
        }).toStrictEqual({
          uploadMatches: false,
          ping: null,
          json: expect.any(Profile),
          jsonMetaData: expect.any(Profile),
          jsonMetaStatus: HttpStatus.fromLiteral("OK"),
          jsonMetaHeader: "server",
          jsonMetaFrozen: true,
          jsonMetaHeadersFrozen: true,
          text: "plain text",
          form: { page: 4, tag: "ok" },
          bytes: new Uint8Array([1, 2, 3, 255]),
          raw: expect.any(Profile),
          wrappedIsBrand: true,
          wrappedBody: expect.any(Profile),
          wrappedVersion: 9,
          wrappedMetaBody: expect.any(Profile),
          wrappedMetaEtag: "v9",
          wrappedMetaFrozen: true,
          wrappedEmptyBrand: true,
          wrappedEmptyBody: undefined,
          wrappedEmptyEtag: "empty-tag",
          encodedHeaders: expect.any(Profile),
          encodedCredits: 23n,
          multi: expect.any(Profile),
        });
        /* oxlint-enable typescript/no-unsafe-assignment */
      })
  );

  it.effect(
    "round-trips HTTP SSE (data, events, WithHeaders) and NDJSON live and streamed views",
    () =>
      Effect.gen(function* roundTripsHttpStreams() {
        const CustomEvent = Schema.Struct({
          ...Sse.EventEncoded.fields,
          event: Schema.Literal("tick"),
          data: Schema.fromJsonString(Schema.toCodecJson(Profile)),
        });

        const api = HttpApi.make("hydration-streams").add(
          HttpApiGroup.make("streams").add(
            HttpApiEndpoint.get("sseData", "/sse-data", {
              success: HttpApiSchema.StreamSse({
                data: Schema.Union([
                  Profile,
                  Schema.Undefined,
                  Schema.Null,
                  DiagnosticEvent,
                ]),
              }),
            }),
            HttpApiEndpoint.get("sseEvents", "/sse-events", {
              success: HttpApiSchema.StreamSse({
                events: CustomEvent,
              }),
            }),
            HttpApiEndpoint.get("ndjson", "/ndjson", {
              success: HttpApiSchema.StreamNdjson({
                schema: Schema.UndefinedOr(Schema.NullOr(Profile)),
              }),
            }),
            HttpApiEndpoint.get("ndjsonHeaders", "/ndjson-headers", {
              success: HttpApiSchema.WithHeaders(
                HttpApiSchema.StreamNdjson({ schema: Profile }),
                { "x-stream-id": Schema.String }
              ),
            })
          )
        );

        const client = yield* makeUnusedHttpClient(api);

        const http = createHttpApiQueryUtils(api, { client });

        const registry = createContractHydrationRegistry(api);

        const server = yield* makeQueryClient();
        const browser = yield* makeQueryClient();

        const sseDataStreamKey = http.streams.sseData.streamedKey({
          maxChunks: "unbounded",
        });

        const sseDataLiveKey = http.streams.sseData.liveKey();

        const sseEventsStreamKey = http.streams.sseEvents.streamedKey({
          maxChunks: "unbounded",
        });

        const ndjsonStreamKey = http.streams.ndjson.streamedKey({
          maxChunks: "unbounded",
        });

        const ndjsonLiveKey = http.streams.ndjson.liveKey();
        const ndjsonHeadersKey = http.streams.ndjsonHeaders.liveKey();

        server.setQueryData(sseDataStreamKey, [
          profile,
          diagnosticEvent,
          undefined,
          null,
        ]);
        server.setQueryData(sseDataLiveKey, null);
        server.setQueryData(sseEventsStreamKey, [
          { event: "tick", data: profile },
        ]);
        server.setQueryData(ndjsonStreamKey, [profile, undefined, null]);
        server.setQueryData(ndjsonLiveKey, null);
        server.setQueryData(
          ndjsonHeadersKey,
          HttpApiSchema.withHeaders({
            body: profile,
            headers: { "x-stream-id": "s-1" },
          })
        );

        yield* roundTripJson(registry, server, browser);

        const restoredWrapped = browser.getQueryData(ndjsonHeadersKey);
        /* oxlint-disable typescript/no-unsafe-assignment */
        expect({
          sseDataStream: browser.getQueryData(sseDataStreamKey),
          sseDataLive: browser.getQueryData(sseDataLiveKey),
          sseEventsStream: browser.getQueryData(sseEventsStreamKey),
          ndjsonStream: browser.getQueryData(ndjsonStreamKey),
          ndjsonLive: browser.getQueryData(ndjsonLiveKey),
          wrappedBrand: Predicate.hasProperty(
            restoredWrapped,
            HttpApiSchema.WithHeadersValueTypeId
          ),
          wrappedBody: restoredWrapped?.body,
          wrappedHeader: restoredWrapped?.headers["x-stream-id"],
        }).toStrictEqual({
          sseDataStream: [
            expect.any(Profile),
            diagnosticEvent,
            undefined,
            null,
          ],
          sseDataLive: null,
          sseEventsStream: [{ event: "tick", data: expect.any(Profile) }],
          ndjsonStream: [expect.any(Profile), undefined, null],
          ndjsonLive: null,
          wrappedBrand: true,
          wrappedBody: expect.any(Profile),
          wrappedHeader: "s-1",
        });
        /* oxlint-enable typescript/no-unsafe-assignment */
      })
  );

  it.effect(
    "inherits custom HTTP query codec into metadata.data and infinite.page",
    () =>
      Effect.gen(function* inheritsHttpQueryOverride() {
        const Tagged = Schema.String.pipe(
          Schema.decodeTo(
            Schema.String,
            SchemaTransformation.transform({
              decode: (value) => value.replace(/^override:/u, ""),
              encode: (value) => `override:${value}`,
            })
          )
        );

        const api = HttpApi.make("inherit-http").add(
          HttpApiGroup.make("items").add(
            HttpApiEndpoint.get("get", "/items", { success: Schema.String })
          )
        );

        const client = yield* makeUnusedHttpClient(api);

        const http = createHttpApiQueryUtils(api, { client });

        const registry = createContractHydrationRegistry(api, {
          paths: {
            "items.get": {
              query: Tagged,
              metadata: { headers: ["etag"] },
              infinite: { pageParam: Schema.Int },
            },
          },
        });

        const server = yield* makeQueryClient();
        const browser = yield* makeQueryClient();
        const metaKey = http.items.get.metadataKey();
        const infKey = http.items.get.infiniteKey();
        server.setQueryData(metaKey, {
          data: "hello",
          status: HttpStatus.fromLiteral("OK"),
          headers: { etag: "1" },
        });
        server.setQueryData(infKey, {
          pages: ["hello"],
          pageParams: [1],
        });
        const snapshot = dehydrate(server);
        const encoded = yield* registry.encodeQueries(snapshot.queries);

        const decoded = yield* registry.decodeQueries(encoded);
        hydrate(browser, { ...snapshot, queries: decoded });
        const restoredMeta = browser.getQueryData(metaKey);
        expect({
          encoded: encoded.map(({ state }) => state.data),
          restoredMeta,
          metaFrozen: Object.isFrozen(restoredMeta),
          headersFrozen: Object.isFrozen(restoredMeta?.headers),
          restoredInf: browser.getQueryData(infKey),
        }).toStrictEqual({
          encoded: [
            {
              data: "override:hello",
              status: HttpStatus.fromLiteral("OK"),
              headers: { etag: "1" },
            },
            { pages: ["override:hello"], pageParams: [1] },
          ],
          restoredMeta: {
            data: "hello",
            status: HttpStatus.fromLiteral("OK"),
            headers: { etag: "1" },
          },
          metaFrozen: true,
          headersFrozen: true,
          restoredInf: {
            pages: ["hello"],
            pageParams: [1],
          },
        });
      })
  );

  it.effect(
    "preserves cached HttpApiSchema.asNoContent values across query, metadata, and infinite views without re-invoking the factory",
    () =>
      Effect.gen(function* preservesAsNoContentValues() {
        let stampCalls = 0;
        let profileCalls = 0;

        const Synthesized = Schema.Struct({ stamp: Schema.Finite }).pipe(
          HttpApiSchema.asNoContent({
            decode: () => {
              stampCalls += 1;

              return { stamp: stampCalls };
            },
          }),
          HttpApiSchema.status("NoContent")
        );

        const SynthesizedProfile = Profile.pipe(
          HttpApiSchema.asNoContent({
            decode: () => {
              profileCalls += 1;

              return new Profile({
                name: `cached-${profileCalls}`,
                credits: BigInt(profileCalls),
                avatar: new Uint8Array([profileCalls]),
              });
            },
          }),
          HttpApiSchema.status("NoContent")
        );

        const api = HttpApi.make("no-content-hydration").add(
          HttpApiGroup.make("items").add(
            HttpApiEndpoint.get("synthesized", "/synthesized", {
              success: Synthesized,
            }),
            HttpApiEndpoint.get("profile", "/profile", {
              success: SynthesizedProfile,
            }),
            HttpApiEndpoint.get("empty", "/empty", {
              success: HttpApiSchema.NoContent,
            })
          )
        );

        const client = yield* makeStubHttpClient(
          api,
          () =>
            new Response(null, { status: HttpStatus.fromLiteral("NoContent") })
        );

        const http = createHttpApiQueryUtils(api, { client });

        const registry = createContractHydrationRegistry(api, {
          views: { metadata: { headers: [] } },
          paths: {
            "items.synthesized": {
              infinite: { pageParam: Schema.Int },
            },
            "items.empty": {
              infinite: { pageParam: Schema.Int },
            },
          },
        });

        const server = yield* makeQueryClient();
        const browser = yield* makeQueryClient();

        const queryResult = yield* Effect.promise(
          async () => await server.query(http.items.synthesized.queryOptions())
        );

        const profileResult = yield* Effect.promise(
          async () => await server.query(http.items.profile.queryOptions())
        );

        const emptyResult = yield* Effect.promise(
          async () => await server.query(http.items.empty.queryOptions())
        );

        server.setQueryData(http.items.synthesized.metadataKey(), {
          data: queryResult,
          status: HttpStatus.fromLiteral("NoContent"),
          headers: {},
        });
        server.setQueryData(http.items.synthesized.infiniteKey(), {
          pages: [queryResult],
          pageParams: [1],
        });
        server.setQueryData(http.items.empty.metadataKey(), {
          data: null,
          status: HttpStatus.fromLiteral("NoContent"),
          headers: {},
        });
        server.setQueryData(http.items.empty.infiniteKey(), {
          pages: [null],
          pageParams: [1],
        });

        const callsBeforeHydration = { stampCalls, profileCalls };
        yield* roundTripJson(registry, server, browser);

        const hydratedProfile = browser.getQueryData(
          http.items.profile.queryKey()
        );

        expect({
          emptyResult,
          callsBeforeHydration,
          callsAfterHydration: { stampCalls, profileCalls },
          hydratedQuery: browser.getQueryData(
            http.items.synthesized.queryKey()
          ),
          hydratedMeta: browser.getQueryData(
            http.items.synthesized.metadataKey()
          )?.data,
          hydratedInfinite: browser.getQueryData(
            http.items.synthesized.infiniteKey()
          ),
          hydratedProfileInstance: hydratedProfile instanceof Profile,
          hydratedProfileName: hydratedProfile?.name,
          hydratedEmpty: browser.getQueryData(http.items.empty.queryKey()),
          hydratedEmptyMeta: browser.getQueryData(
            http.items.empty.metadataKey()
          )?.data,
          hydratedEmptyInfinite: browser.getQueryData(
            http.items.empty.infiniteKey()
          ),
        }).toStrictEqual({
          emptyResult: null,
          callsBeforeHydration: { stampCalls: 1, profileCalls: 1 },
          callsAfterHydration: { stampCalls: 1, profileCalls: 1 },
          hydratedQuery: { stamp: 1 },
          hydratedMeta: { stamp: 1 },
          hydratedInfinite: { pages: [{ stamp: 1 }], pageParams: [1] },
          hydratedProfileInstance: true,
          hydratedProfileName: profileResult.name,
          hydratedEmpty: null,
          hydratedEmptyMeta: null,
          hydratedEmptyInfinite: { pages: [null], pageParams: [1] },
        });
      })
  );

  it.effect("keeps cached asNoContent values inside unions and wrappers", () =>
    Effect.gen(function* keepsNestedAsNoContentValues() {
      let factoryCalls = 0;

      const factory = () => {
        factoryCalls += 1;

        return "factory";
      };

      const SynthesizedUnion = Schema.Union([
        Schema.String.pipe(HttpApiSchema.asNoContent({ decode: factory })),
        Schema.Finite,
      ]);

      const TransformedUnion = SynthesizedUnion.pipe(
        Schema.decodeTo(
          Schema.Struct({
            value: Schema.Union([Schema.String, Schema.Finite]),
          }),
          SchemaTransformation.transform({
            decode: (value) => ({ value }),
            encode: ({ value }) => value,
          })
        )
      );

      const WrappedVoid = HttpApiSchema.WithHeaders(
        Schema.Void.pipe(
          HttpApiSchema.asNoContent({
            decode: () => {
              factory();
            },
          })
        ),
        { "x-id": Schema.String }
      );

      const api = HttpApi.make("bodyless").add(
        HttpApiGroup.make("items").add(
          HttpApiEndpoint.get("union", "/union", {
            success: SynthesizedUnion,
          }),
          HttpApiEndpoint.get("transformedUnion", "/transformed-union", {
            success: TransformedUnion,
          }),
          HttpApiEndpoint.get("wrappedVoid", "/wrapped-void", {
            success: WrappedVoid,
          })
        )
      );

      const wrapped = HttpApiSchema.withHeaders({
        body: undefined,
        headers: { "x-id": "1" },
      });

      expect(
        yield* restoreQueries(createContractHydrationRegistry(api), [
          [httpKey("bodyless", "items.union"), "cached"],
          [httpKey("bodyless", "items.transformedUnion"), { value: "cached" }],
          [httpKey("bodyless", "items.wrappedVoid"), wrapped],
        ])
      ).toStrictEqual(["cached", { value: "cached" }, wrapped]);
      expect(factoryCalls).toBe(0);
    })
  );

  it.effect("runs a transform that passes through an intermediate Void", () =>
    Effect.gen(function* runsIntermediateVoidTransform() {
      const ThroughVoid = Schema.String.pipe(
        Schema.decodeTo(
          Schema.Void,
          SchemaTransformation.transform({
            decode: Function.constVoid,
            encode: () => "wire-string",
          })
        ),
        Schema.decodeTo(
          Schema.declare(isOpaqueBox),
          SchemaTransformation.transform({
            decode: () => makeOpaqueBox("decoded"),
            encode: Function.constVoid,
          })
        )
      );

      const api = HttpApi.make("through-void").add(
        HttpApiGroup.make("items").add(
          HttpApiEndpoint.get("read", "/read", { success: ThroughVoid })
        )
      );

      expect(
        yield* restoreQueries(createContractHydrationRegistry(api), [
          [httpKey("through-void", "items.read"), makeOpaqueBox("live")],
        ])
      ).toStrictEqual([makeOpaqueBox("decoded")]);
    })
  );

  it.effect(
    "omits HTTP metadata by default and filters raw headers to the explicit allowlist",
    () =>
      Effect.gen(function* enforcesMetadataHeaderAllowlist() {
        const api = HttpApi.make("meta-headers").add(
          HttpApiGroup.make("docs").add(
            HttpApiEndpoint.get("read", "/doc", { success: Schema.String }),
            HttpApiEndpoint.get("other", "/other", { success: Schema.String })
          )
        );

        const client = yield* makeStubHttpClient(api, () =>
          Response.json("doc-body", {
            headers: {
              etag: '"v1"',
              "x-public": "visible",
              "set-cookie": "session=secret-cookie",
              "x-internal-token": "server-only-secret",
            },
          })
        );

        const http = createHttpApiQueryUtils(api, { client });
        const defaultRegistry = createContractHydrationRegistry(api);

        const allowlistedRegistry = createContractHydrationRegistry(api, {
          views: { metadata: { headers: ["ETag", "x-public"] } },
          paths: { "docs.other": { metadata: false } },
        });

        const server = yield* makeQueryClient();
        const browser = yield* makeQueryClient();
        yield* Effect.promise(
          async () => await server.query(http.docs.read.metadataOptions())
        );
        const snapshot = dehydrate(server);

        const unknownErr = yield* Effect.flip(
          defaultRegistry.encodeQueries(snapshot.queries)
        );

        const encoded = yield* allowlistedRegistry.encodeQueries(
          snapshot.queries
        );

        const encodedJson = JSON.stringify(encoded);
        const decoded = yield* allowlistedRegistry.decodeQueries(encoded);
        hydrate(browser, { ...snapshot, queries: decoded });
        const hydrated = browser.getQueryData(http.docs.read.metadataKey());

        const invalidViews = { metadata: false } as const;
        Reflect.set(invalidViews, "metadata", true);

        const invalidMetadataErr = captureThrown(HydrationCodecError, () => {
          createContractHydrationRegistry(api, { views: invalidViews });
        });

        expect({
          defaultMatches: defaultRegistry.matches(http.docs.read.metadataKey()),
          otherDisabledMatches: allowlistedRegistry.matches(
            http.docs.other.metadataKey()
          ),
          unknownCode:
            unknownErr instanceof HydrationCodecError
              ? unknownErr.code
              : undefined,
          invalidCode: invalidMetadataErr.code,
          leakedCookie: encodedJson.includes("secret-cookie"),
          leakedInternal: encodedJson.includes("server-only-secret"),
          hydrated,
          frozen: Object.isFrozen(hydrated?.headers),
        }).toStrictEqual({
          defaultMatches: false,
          otherDisabledMatches: false,
          unknownCode: "UnknownQuery",
          invalidCode: "InvalidContractPath",
          leakedCookie: false,
          leakedInternal: false,
          hydrated: {
            data: "doc-body",
            status: HttpStatus.fromLiteral("OK"),
            headers: { etag: '"v1"', "x-public": "visible" },
          },
          frozen: true,
        });
      })
  );
});

describe("contract hydration options", () => {
  it("honors top-level view toggles supplied by getters and non-enumerable properties", () => {
    const group = RpcGroup.make(Rpc.make("read", { success: ServiceString }));
    const views = { query: false } as const;
    const inheritedOptions = { views };
    Object.setPrototypeOf(inheritedOptions, {
      get views() {
        return views;
      },
    });
    Reflect.deleteProperty(inheritedOptions, "views");
    Object.defineProperty(views, "query", { enumerable: false });

    for (const options of [inheritedOptions, { views }]) {
      const registry: HydrationRegistry = createContractHydrationRegistry(
        group,
        options
      );

      expect(registry.matches(rpcKey("read"))).toBe(false);
    }
  });

  it("honors a top-level paths getter on RPC and HTTP hydration options", () => {
    const group = RpcGroup.make(Rpc.make("read", { success: ServiceString }));

    const api = HttpApi.make("getter-paths").add(
      HttpApiGroup.make("values", { topLevel: true }).add(
        HttpApiEndpoint.get("read", "/value", { success: ServiceString })
      )
    );

    const prototype = {
      get paths() {
        return { read: false } as const;
      },
    };

    const options = { paths: prototype.paths };
    Object.setPrototypeOf(options, prototype);
    Reflect.deleteProperty(options, "paths");

    const rpc: HydrationRegistry = createContractHydrationRegistry(
      group,
      options
    );

    const http: HydrationRegistry = createContractHydrationRegistry(
      api,
      options
    );

    expect([
      rpc.matches(rpcKey("read")),
      http.matches(httpKey("getter-paths", "read")),
      http.matches(httpKey("getter-paths", "read", "metadata")),
    ]).toStrictEqual([false, false, false]);
  });

  it("reads each own hydration view override once", () => {
    const group = RpcGroup.make(Rpc.make("read", { success: Schema.String }));
    let reads = 0;

    const registry = createContractHydrationRegistry(group, {
      paths: {
        read: {
          get query() {
            reads += 1;

            return reads === 1 ? false : undefined;
          },
        },
      },
    });

    expect(reads).toBe(1);
    expect(registry.matches(rpcKey("read"))).toBe(false);
  });

  it("ignores inherited view overrides on accepted RPC and HTTP paths", () => {
    const group = RpcGroup.make(Rpc.make("read", { success: Schema.String }));

    const api = HttpApi.make("own-views").add(
      HttpApiGroup.make("values", { topLevel: true }).add(
        HttpApiEndpoint.get("read", "/value", { success: Schema.String })
      )
    );

    const inherited = {
      query: false,
      infinite: { pageParam: Schema.Int },
    };

    const config = {};
    Object.setPrototypeOf(config, { ...inherited, metadata: false });
    const options = { paths: { read: config } };
    const rpcRegistry = createContractHydrationRegistry(group, options);

    const httpRegistry = createContractHydrationRegistry(api, {
      views: { metadata: { headers: [] } },
      ...options,
    });

    expect([
      rpcRegistry.matches(rpcKey("read")),
      httpRegistry.matches(httpKey("own-views", "read")),
      httpRegistry.matches(httpKey("own-views", "read", "metadata")),
      rpcRegistry.matches(rpcKey("read", "infinite")),
      httpRegistry.matches(httpKey("own-views", "read", "infinite")),
    ]).toStrictEqual([true, true, true, false, false]);
  });

  it("reads hydration overrides only from own path properties", () => {
    const group = RpcGroup.make(
      Rpc.make("toString", { success: Schema.String })
    );

    const api = HttpApi.make("inherited").add(
      HttpApiGroup.make("root", { topLevel: true }).add(
        HttpApiEndpoint.get("toString", "/text", { success: Schema.String })
      )
    );

    expect(
      createContractHydrationRegistry(group).matches(rpcKey("toString"))
    ).toBe(true);
    expect(
      createContractHydrationRegistry(api).matches(
        httpKey("inherited", "toString")
      )
    ).toBe(true);
    expect(
      createContractHydrationRegistry(group, {
        paths: { toString: false },
      }).matches(rpcKey("toString"))
    ).toBe(false);
    expect(
      createContractHydrationRegistry(api, {
        paths: { toString: false },
      }).matches(httpKey("inherited", "toString"))
    ).toBe(false);
  });

  it("reads the metadata allowlist only from own view properties", () => {
    const api = HttpApi.make("own-metadata").add(
      HttpApiGroup.make("items").add(
        HttpApiEndpoint.get("read", "/read", { success: Schema.String })
      )
    );

    const inheritedViews = {};
    Object.setPrototypeOf(inheritedViews, {
      metadata: { headers: ["etag"] },
    });

    const getterViews = {
      get metadata() {
        return { headers: ["etag"] } as const;
      },
    };

    const nonEnumerableViews = {};
    Object.defineProperty(nonEnumerableViews, "metadata", {
      value: { headers: ["etag"] },
      enumerable: false,
    });

    const matchesMetadata = [
      inheritedViews,
      getterViews,
      nonEnumerableViews,
    ].map((views) =>
      createContractHydrationRegistry(api, { views }).matches(
        httpKey("own-metadata", "items.read", "metadata")
      )
    );

    expect(matchesMetadata).toStrictEqual([false, true, true]);
  });
});

const labeledAccount = new LabeledAccount({ id: 2n });

const OpaqueFromUnknown = Schema.fromJsonString(Schema.Unknown).pipe(
  Schema.decodeTo(
    Schema.declare(isOpaqueBox),
    SchemaTransformation.transformEffect({
      decode: (json) =>
        Effect.map(
          SchemaParser.decodeUnknownEffect(Schema.String)(json),
          makeOpaqueBox
        ),
      encode: (box) => Effect.succeed(box.secret),
    })
  )
);

describe.each<{
  readonly name: string;
  readonly success: Schema.Codec<unknown, unknown>;
  readonly value: unknown;
}>([
  {
    name: "a fixed property beside a union index signature",
    success: Schema.StructWithRest(Schema.Struct({ id: Schema.String }), [
      Schema.Record(Schema.String, Member),
    ]),
    value: { id: "x", count: 1n, text: "1" },
  },
  {
    name: "a fixed property beside a union template-literal signature",
    success: Schema.StructWithRest(Schema.Struct({ "x-id": Schema.String }), [
      Schema.Record(Schema.TemplateLiteral(["x-", Schema.String]), Member),
    ]),
    value: { "x-id": "x", "x-count": 1n, "x-text": "1" },
  },
  {
    name: "a union nested in an optional value",
    success: Schema.UndefinedOr(Schema.Struct({ id: Member })),
    value: { id: "42" },
  },
  {
    name: "a union nested in a one-member union",
    success: Schema.Struct({
      nested: Schema.Union([Schema.Struct({ id: Member })]),
    }),
    value: { nested: { id: "42" } },
  },
  {
    name: `a union member with the instance field "${labeledAccount.label}"`,
    success: Schema.Union([
      Schema.Struct({ id: Schema.String }),
      Schema.Struct({ id: Schema.String, owner: LabeledAccount }),
    ]),
    value: { id: "1", owner: labeledAccount },
  },
  {
    name: "a class before a struct that declares its instance field",
    success: Schema.Union([
      LabeledAccount,
      Schema.Struct({ id: Schema.BigInt, label: Schema.String }),
    ]),
    value: labeledAccount,
  },
  {
    name: "a class after a struct with fewer fields",
    success: Schema.Union([
      Schema.Struct({ id: Schema.BigInt }),
      LabeledAccount,
    ]),
    value: labeledAccount,
  },
  {
    name: "a nested field that only the later union member declares",
    success: Schema.Union([
      Schema.Struct({ data: Schema.Struct({ id: Schema.String }) }),
      Schema.Struct({
        data: Schema.Struct({ id: Schema.String, owner: LabeledAccount }),
      }),
    ]),
    value: { data: { id: "1", owner: labeledAccount } },
  },
  {
    name: "a class whose in-memory input is not JSON",
    success: Schema.Struct({ id: Schema.BigIntFromString }).pipe(
      Schema.decodeTo(LabeledAccount)
    ),
    value: new LabeledAccount({ id: 1n }),
  },
  {
    name: "a transformed index signature beside a fixed property",
    success: Schema.StructWithRest(Schema.Struct({ id: Schema.String }), [
      Schema.Record(
        Schema.String.pipe(Schema.decode(SchemaTransformation.snakeToCamel())),
        Member
      ),
    ]),
    value: { id: "x", itemCount: 1n, itemText: "1" },
  },
  {
    name: "a numeric index signature beside a fixed property",
    success: Schema.StructWithRest(Schema.Struct({ id: Schema.String }), [
      Schema.Record(Schema.Finite, Member),
    ]),
    value: { id: "x", 1: 1n, 2: "1" },
  },
  {
    name: "a class after a union member that only decodes",
    success: Schema.Union([
      Schema.String.pipe(
        Schema.decodeTo(LabeledAccount, {
          decode: SchemaGetter.transform((id: string) => ({ id: BigInt(id) })),
          encode: SchemaGetter.forbidden(() => "decode only"),
        })
      ),
      LabeledAccount,
    ]),
    value: labeledAccount,
  },
  {
    name: "a value that the first matching union member cannot encode",
    success: Schema.Union([
      Schema.String.check(Schema.isPattern(/^[0-9]$/u)).pipe(
        Schema.decodeTo(Schema.FiniteFromString)
      ),
      Schema.Finite,
    ]),
    value: 42,
  },
  {
    name: "a value beside a smaller member and one that only decodes",
    success: Schema.Union([
      Schema.Struct({ id: Schema.String }),
      Schema.Struct({ uid: Schema.String }).pipe(
        Schema.decodeTo(
          Schema.Struct({ id: Schema.String, name: Schema.String }),
          {
            decode: SchemaGetter.transform(
              ({ uid }: { readonly uid: string }) => ({
                id: uid,
                name: "",
              })
            ),
            encode: SchemaGetter.forbidden(() => "decode only"),
          }
        )
      ),
      Schema.Struct({ id: Schema.String, name: Schema.String }),
    ]),
    value: { id: "1", name: "a" },
  },
  {
    name: "a value that the first member cannot encode beside an opaque value",
    success: Schema.Struct({
      box: OpaqueFromUnknown,
      count: Schema.Union([
        Schema.String.check(Schema.isPattern(/^[0-9]$/u)).pipe(
          Schema.decodeTo(Schema.FiniteFromString)
        ),
        Schema.Finite,
      ]),
    }),
    value: { box: makeOpaqueBox("42"), count: 42 },
  },
  {
    name: "an opaque value encoded through Schema.Unknown",
    success: OpaqueFromUnknown,
    value: makeOpaqueBox("42"),
  },
])("lossless derivation", ({ name, success, value }) => {
  it.effect(`restores ${name}`, () =>
    Effect.gen(function* restoresValue() {
      const registry = createContractHydrationRegistry(
        RpcGroup.make(Rpc.make("read", { success }))
      );

      expect(
        yield* restoreQueries(registry, [[rpcKey("read"), value]])
      ).toStrictEqual([value]);
    })
  );
});

describe.each([
  {
    name: "a struct",
    success: Schema.Union([
      Schema.Struct({ type: Schema.Literal("A"), id: Schema.String }),
      Schema.Struct({ type: Schema.Literal("B"), count: Schema.BigInt }),
    ]),
    value: { type: "B", count: 2n, extra: true },
    restored: { type: "B", count: 2n },
  },
  {
    name: "a template-literal signature",
    success: Schema.StructWithRest(Schema.Struct({ "x-id": Schema.String }), [
      Schema.Record(Schema.TemplateLiteral(["x-", Schema.String]), Member),
    ]),
    value: { "x-id": "x", "x-count": 1n, extra: true },
    restored: { "x-id": "x", "x-count": 1n },
  },
])("undeclared keys", ({ name, success, value, restored }) => {
  it.effect(`drops a key that ${name} does not declare`, () =>
    Effect.gen(function* dropsUndeclaredKey() {
      const registry = createContractHydrationRegistry(
        RpcGroup.make(Rpc.make("read", { success }))
      );

      expect(
        yield* restoreQueries(registry, [[rpcKey("read"), value]])
      ).toStrictEqual([restored]);
    })
  );
});

it.effect("chooses the HTTP success whose decoded type accepts the value", () =>
  Effect.gen(function* choosesHttpSuccess() {
    const registry = createContractHydrationRegistry(
      HttpApi.make("successes").add(
        HttpApiGroup.make("values").add(
          HttpApiEndpoint.get("read", "/read", {
            success: [
              Schema.Struct({
                value: Schema.Union([
                  Schema.Struct({ id: Schema.String }),
                  Schema.Struct({ name: Schema.String }),
                ]),
              }),
              HttpApiSchema.status("Created")(
                Schema.Struct({
                  value: Schema.Struct({
                    id: Schema.String,
                    count: Schema.BigInt,
                  }),
                })
              ),
            ],
          })
        )
      )
    );

    const value = { value: { id: "x", count: 1n } };

    expect(
      yield* restoreQueries(registry, [
        [httpKey("successes", "values.read"), value],
      ])
    ).toStrictEqual([value]);
  })
);

const countedString = () => {
  const checked = vi.fn<(value: string) => boolean>(() => true);

  return { checked, schema: Schema.String.check(Schema.makeFilter(checked)) };
};

it.effect(
  "checks the leaf of a recursive union with a class a few times per level",
  () =>
    Effect.gen(function* encodesRecursiveClassUnion() {
      interface Owned {
        readonly child: OwnedTree;
        readonly owner: LabeledAccount;
      }

      type OwnedTree = Owned | string;

      const { checked, schema: Leaf } = countedString();

      const TreeSchema: Schema.Codec<OwnedTree, unknown> = Schema.Union([
        Leaf,
        Schema.Struct({
          child: Schema.suspend(() => TreeSchema),
          owner: LabeledAccount,
        }),
      ]);

      let tree: OwnedTree = "leaf";

      const depth = 8;

      for (let level = 0; level < depth; level += 1) {
        tree = { child: tree, owner: labeledAccount };
      }

      const registry = createContractHydrationRegistry(
        RpcGroup.make(Rpc.make("read", { success: TreeSchema }))
      );

      expect(
        yield* restoreQueries(registry, [[rpcKey("read"), tree]])
      ).toStrictEqual([tree]);
      expect(checked.mock.calls.length).toBeLessThanOrEqual(3 * (depth + 1));
    })
);

it.effect(
  "drops an undeclared field of a recursive union without exponential work",
  () =>
    Effect.gen(function* encodesUndeclaredField() {
      interface Thread {
        readonly id: string;
        readonly replies: readonly (Thread | DeletedThread)[];
      }

      interface DeletedThread extends Thread {
        readonly deleted: true;
      }

      const { checked, schema: Id } = countedString();

      const Replies: Schema.Codec<Thread["replies"], unknown> = Schema.Array(
        Schema.suspend(() =>
          Schema.Union([
            Schema.Struct({
              id: Id,
              replies: Replies,
              deleted: Schema.Literal(true),
            }),
            ThreadSchema,
          ])
        )
      );

      const ThreadSchema = Schema.Struct({ id: Id, replies: Replies });

      const depth = 8;

      const nest = (leaf: Thread) => {
        let thread = leaf;

        for (let level = 0; level < depth; level += 1) {
          thread = { id: "parent", replies: [thread] };
        }

        return thread;
      };

      const leaf = { id: "leaf", replies: [] };

      const edited: Thread & { readonly pending: boolean } = {
        ...leaf,
        pending: true,
      };

      const registry = createContractHydrationRegistry(
        RpcGroup.make(Rpc.make("read", { success: ThreadSchema }))
      );

      expect(
        yield* restoreQueries(registry, [[rpcKey("read"), nest(edited)]])
      ).toStrictEqual([nest(leaf)]);
      expect(checked.mock.calls.length).toBeLessThanOrEqual(
        2 * (depth + 1) ** 2
      );
    })
);

it.effect("checks a leaf at most twice for each tagged branch above it", () =>
  Effect.gen(function* checksLeaf() {
    interface Branch {
      readonly children: readonly TaggedTree[];
      readonly type: "a" | "b" | "c";
    }

    type TaggedTree = Branch | string;

    let checks = 0;

    const Leaf = Schema.String.check(
      Schema.makeFilter(() => {
        checks += 1;

        return true;
      })
    );

    const Children = Schema.Array(Schema.suspend(() => TreeSchema));

    const TreeSchema: Schema.Codec<TaggedTree> = Schema.Union([
      Leaf,
      Schema.Struct({ children: Children, type: Schema.Literal("a") }),
      Schema.Struct({ children: Children, type: Schema.Literal("b") }),
      Schema.Struct({ children: Children, type: Schema.Literal("c") }),
    ]);

    const registry = createContractHydrationRegistry(
      RpcGroup.make(Rpc.make("read", { success: TreeSchema }))
    );

    const countChecks = Effect.fnUntraced(function* countChecks(depth: number) {
      let tree: TaggedTree = "leaf";

      for (let level = 0; level < depth; level += 1) {
        tree = { children: [tree], type: "c" };
      }

      checks = 0;

      expect(
        yield* restoreQueries(registry, [[rpcKey("read"), tree]])
      ).toStrictEqual([tree]);

      return checks;
    });

    const two = yield* countChecks(2);
    const ten = yield* countChecks(10);

    expect(ten - two).toBeLessThanOrEqual(2 * 8);
  })
);

describe("eager validation & HydrationCodecError", () => {
  it.each([
    Schema.MacKey(Mac.hmacSha256),
    Schema.Struct({ key: Schema.MacKey(Mac.hmacSha256) }),
  ])("rejects crypto keys, which Effect never writes as JSON", (success) => {
    const group = RpcGroup.make(Rpc.make("read", { success }));

    expect(() => createContractHydrationRegistry(group)).toThrow(
      expect.objectContaining({ code: "UnencodableSchema", path: "read" })
    );

    const api = HttpApi.make("keys").add(
      HttpApiGroup.make("vault").add(
        HttpApiEndpoint.get("read", "/key", { success })
      )
    );

    expect(() => createContractHydrationRegistry(api)).toThrow(
      expect.objectContaining({
        code: "UnencodableSchema",
        path: "vault.read",
      })
    );
  });

  it("rejects a custom JSON codec that ends in Schema.Any", () => {
    const Box = Schema.declare(isOpaqueBox, {
      toCodecJson: () =>
        Schema.link<OpaqueBox>()(
          Schema.Any,
          SchemaTransformation.transform({
            decode: () => makeOpaqueBox("decoded"),
            encode: Function.identity,
          })
        ),
    });

    const group = RpcGroup.make(Rpc.make("read", { success: Box }));

    expect(() => createContractHydrationRegistry(group)).toThrow(
      expect.objectContaining({ code: "UnencodableSchema" })
    );
  });

  it.effect("derives explicitly JSON-backed opaque and unknown schemas", () =>
    Effect.gen(function* roundTripsExplicitJsonCodecs() {
      const decodeString = SchemaParser.decodeUnknownEffect(Schema.String);

      const opaque = Schema.Json.pipe(
        Schema.decodeTo(
          Schema.declare(isOpaqueBox),
          SchemaTransformation.transformEffect({
            decode: (json) => Effect.map(decodeString(json), makeOpaqueBox),
            encode: (box) => Effect.succeed(box.secret),
          })
        )
      );

      const success = Schema.Struct({
        box: Schema.optionalKey(opaque),
        value: Schema.Json.pipe(Schema.decodeTo(Schema.Unknown)),
        object: Schema.JsonObject.pipe(Schema.decodeTo(Schema.ObjectKeyword)),
      });

      const group = RpcGroup.make(Rpc.make("read", { success }));
      const registry = createContractHydrationRegistry(group);

      const value = {
        box: makeOpaqueBox("42"),
        value: [null, 42],
        object: { ready: true },
      };

      expect(
        yield* restoreQueries(registry, [[rpcKey("read"), value]])
      ).toStrictEqual([value]);
    })
  );

  it.effect(
    "derives a JSON string whose encoding passes through Schema.Unknown",
    () =>
      Effect.gen(function* roundTripsJsonStringThroughUnknown() {
        const Point = Schema.Struct({ x: Schema.Finite });
        const decodePoint = SchemaParser.decodeUnknownEffect(Point);

        const point = Schema.fromJsonString(
          Schema.Unknown.pipe(
            Schema.decodeTo(
              Point,
              SchemaTransformation.transformEffect({
                decode: (value) => decodePoint(value),
                encode: (value) => Effect.succeed(value),
              })
            )
          )
        );

        const group = RpcGroup.make(
          Rpc.make("read", { success: Schema.Struct({ point }) })
        );

        const registry = createContractHydrationRegistry(group);
        expect(
          yield* restoreQueries(registry, [
            [rpcKey("read"), { point: { x: 1.5 } }],
          ])
        ).toStrictEqual([{ point: { x: 1.5 } }]);
      })
  );

  it.each([Schema.Unknown, Schema.ObjectKeyword])(
    "rejects an optional property with an implicit JSON fallback",
    (fallback) => {
      const group = RpcGroup.make(
        Rpc.make("read", {
          success: Schema.Struct({ value: Schema.optionalKey(fallback) }),
        })
      );

      expect(() => createContractHydrationRegistry(group)).toThrow(
        expect.objectContaining({ code: "UnencodableSchema", path: "read" })
      );
    }
  );

  it.effect("derives an explicit JSON codec with a union on the wire", () =>
    Effect.gen(function* roundTripsExplicitUnionCodec() {
      const wire = Schema.Union([Schema.String, Schema.Finite]);

      const decodeValue = SchemaParser.decodeUnknownEffect(
        Schema.Struct({ value: wire })
      );

      const success = wire.pipe(
        Schema.decodeTo(
          Schema.Unknown,
          SchemaTransformation.transformEffect<unknown, string | number>({
            decode: (value) => Effect.succeed({ value }),
            encode: (value) =>
              Effect.map(decodeValue(value), (decoded) => decoded.value),
          })
        )
      );

      const group = RpcGroup.make(Rpc.make("read", { success }));
      const registry = createContractHydrationRegistry(group);
      expect(
        yield* restoreQueries(registry, [[rpcKey("read"), { value: 4 }]])
      ).toStrictEqual([{ value: 4 }]);
    })
  );

  it("rejects opaque Schema.declare, Redacted, and unencodable encodeToWithHeaders unless overridden or opted out", () => {
    const OpaqueSchema = Schema.declare(isOpaqueBox);

    const OpaqueCodec = Schema.String.pipe(
      Schema.decodeTo(
        OpaqueSchema,
        SchemaTransformation.transform({
          decode: makeOpaqueBox,
          encode: (box) => box.secret,
        })
      )
    );

    const opaqueGroup = RpcGroup.make(
      Rpc.make("opaque.get", { success: OpaqueSchema })
    );

    const redactedGroup = RpcGroup.make(
      Rpc.make("secrets.get", {
        success: Schema.Struct({ token: Schema.Redacted(Schema.String) }),
      })
    );

    const unencodableHeadersApi = HttpApi.make("bad-http").add(
      HttpApiGroup.make("boxes").add(
        HttpApiEndpoint.get("get", "/box", {
          success: OpaqueSchema.pipe(
            HttpApiSchema.encodeToWithHeaders(
              {
                body: Schema.String,
                headers: { "x-secret": Schema.String },
              },
              {
                decode: ({ body }) => makeOpaqueBox(body),
                encode: (box) => ({
                  body: box.secret,
                  headers: { "x-secret": "1" },
                }),
              }
            )
          ),
        })
      )
    );

    expect({
      opaque: describeError(() => createContractHydrationRegistry(opaqueGroup)),
      redacted: describeError(() =>
        createContractHydrationRegistry(redactedGroup)
      ),
      headers: describeError(() =>
        createContractHydrationRegistry(unencodableHeadersApi)
      ),
    }).toStrictEqual({
      opaque: { code: "UnencodableSchema", path: "opaque.get", view: "query" },
      redacted: {
        code: "UnencodableSchema",
        path: "secrets.get",
        view: "query",
      },
      headers: { code: "UnencodableSchema", path: "boxes.get", view: "query" },
    });

    expect({
      opaqueOptOut: createContractHydrationRegistry(opaqueGroup, {
        paths: { "opaque.get": false },
      }).matches(rpcKey("opaque.get")),
      opaqueOverride: createContractHydrationRegistry(opaqueGroup, {
        paths: { "opaque.get": { query: OpaqueCodec } },
      }).matches(rpcKey("opaque.get")),
      redactedOptOut: createContractHydrationRegistry(redactedGroup, {
        paths: { "secrets.get": { query: false } },
      }).matches(rpcKey("secrets.get")),
      headersOverride: createContractHydrationRegistry(unencodableHeadersApi, {
        paths: {
          "boxes.get": {
            query: OpaqueCodec,
            metadata: { headers: ["etag"] },
          },
        },
      }).matches(httpKey("bad-http", "boxes.get", "metadata")),
    }).toStrictEqual({
      opaqueOptOut: false,
      opaqueOverride: true,
      redactedOptOut: false,
      headersOverride: true,
    });
  });

  it("rejects nested Redacted schemas inside Option, unions, structs, arrays, suspended schemas, and encoded headers", () => {
    const redactedValue = Schema.RedactedFromValue(Schema.String);

    const suspendedNested = Schema.suspend(() =>
      Schema.Struct({ token: Schema.Option(redactedValue) })
    );

    const rpcCases = [
      RpcGroup.make(
        Rpc.make("opt.get", { success: Schema.Option(redactedValue) })
      ),
      RpcGroup.make(
        Rpc.make("union.get", {
          success: Schema.Union([Schema.String, redactedValue]),
        })
      ),
      RpcGroup.make(
        Rpc.make("struct.get", {
          success: Schema.Struct({
            nested: Schema.Option(redactedValue),
          }),
        })
      ),
      RpcGroup.make(
        Rpc.make("array.get", {
          success: Schema.Array(redactedValue),
        })
      ),
      RpcGroup.make(
        Rpc.make("suspend.get", {
          success: suspendedNested,
        })
      ),
    ];

    const httpOptionApi = HttpApi.make("nested-redacted-http").add(
      HttpApiGroup.make("secrets").add(
        HttpApiEndpoint.get("get", "/secret", {
          success: Schema.Option(redactedValue),
        })
      )
    );

    const encodedHeadersApi = HttpApi.make("encoded-redacted").add(
      HttpApiGroup.make("items").add(
        HttpApiEndpoint.get("read", "/read", {
          success: Schema.String.pipe(
            HttpApiSchema.encodeToWithHeaders(
              {
                body: Schema.String,
                headers: { "x-secret": redactedValue },
              },
              {
                decode: ({ body }) => body,
                encode: (body) => ({
                  body,
                  headers: { "x-secret": Redacted.make("secret") },
                }),
              }
            )
          ),
        })
      )
    );

    const codes = [
      ...rpcCases.map(
        (group) =>
          describeError(() => createContractHydrationRegistry(group)).code
      ),
      describeError(() => createContractHydrationRegistry(httpOptionApi)).code,
      describeError(() => createContractHydrationRegistry(encodedHeadersApi))
        .code,
    ];

    expect([...new Set(codes)]).toStrictEqual(["UnencodableSchema"]);
    expect(
      createContractHydrationRegistry(httpOptionApi, {
        paths: { "secrets.get": false },
      }).matches(httpKey("nested-redacted-http", "secrets.get"))
    ).toBe(false);
  });

  it("rejects unknown paths, ambiguous dotted HTTP paths, and invalid keyPrefix eagerly", () => {
    const group = RpcGroup.make(
      Rpc.make("users.get", { success: Schema.String })
    );

    const ambiguousApi = HttpApi.make("ambiguous")
      .add(
        HttpApiGroup.make("a").add(
          HttpApiEndpoint.get("b.c", "/1", { success: Schema.String })
        )
      )
      .add(
        HttpApiGroup.make("a.b").add(
          HttpApiEndpoint.get("c", "/2", { success: Schema.String })
        )
      );

    const hiddenPaths = { "a.b.c": false } as const;
    Object.defineProperty(hiddenPaths, "a.b.c", { enumerable: false });

    const invalidPrefix = {
      code: "InvalidKeyPrefix",
      path: undefined,
      view: undefined,
    };

    const ambiguous = {
      code: "InvalidContractPath",
      path: "a.b.c",
      view: undefined,
    };

    expect([
      describeError(() =>
        // @ts-expect-error runtime empty keyPrefix check
        createContractHydrationRegistry(group, { keyPrefix: [] })
      ),
      describeError(() =>
        // @ts-expect-error runtime non-JSON keyPrefix check
        createContractHydrationRegistry(group, { keyPrefix: [new Date(0)] })
      ),
      describeError(() =>
        // @ts-expect-error runtime unknown path check
        createContractHydrationRegistry(group, {
          paths: { "users.missing": false },
        })
      ),
      describeError(() =>
        createContractHydrationRegistry(ambiguousApi, {
          paths: { "a.b.c": false },
        })
      ),
      describeError(() =>
        createContractHydrationRegistry(ambiguousApi, { paths: hiddenPaths })
      ),
    ]).toStrictEqual([
      invalidPrefix,
      invalidPrefix,
      { code: "UnknownPath", path: "users.missing", view: undefined },
      ambiguous,
      ambiguous,
    ]);
    expect(
      createContractHydrationRegistry(ambiguousApi).matches([
        "effect-api-query:v2:[]",
        "http",
        "ambiguous",
        "a",
        "b.c",
        null,
        "query",
      ])
    ).toBe(true);
  });
});

const EncodeSvc = Context.Service<{ readonly offset: bigint }>(
  "UnionEncodeSvc"
);

it.effect(
  "round-trips an encoded-side union with separate Effect services",
  () =>
    Effect.gen(function* roundTripsTransformedUnion() {
      const Value = Schema.Union([Schema.BigInt, Schema.String]);

      const Transformed = Value.pipe(
        Schema.decodeTo(
          Schema.declare(Schema.is(Schema.Struct({ value: Value }))),
          SchemaTransformation.transformEffect({
            decode: (value) =>
              DecodeSvc.pipe(
                Effect.map(({ tag }) => ({
                  value: Predicate.isString(value)
                    ? value.slice(tag.length)
                    : value - 1n,
                }))
              ),
            encode: ({ value }) =>
              EncodeSvc.pipe(
                Effect.map(({ offset }) =>
                  Predicate.isString(value)
                    ? `${offset}${value}`
                    : value + offset
                )
              ),
          })
        )
      );

      const group = RpcGroup.make(Rpc.make("read", { success: Transformed }));
      const registry = createContractHydrationRegistry(group);
      const key = rpcKey("read");
      const server = yield* makeQueryClient();
      server.setQueryData(key, { value: "42" });
      const snapshot = dehydrate(server);

      const encoded = yield* registry
        .encodeQueries(snapshot.queries)
        .pipe(Effect.provideService(EncodeSvc, { offset: 1n }));

      const json = JSON.stringify({ ...snapshot, queries: encoded });

      const strictJson = yield* Schema.decodeEffect(
        Schema.fromJsonString(Schema.Json)
      )(json);

      const wire = parseSnapshot(json);
      expect(wire).toStrictEqual(strictJson);

      const decoded = yield* registry
        .decodeQueries(wire.queries)
        .pipe(Effect.provideService(DecodeSvc, { tag: "1" }));

      const browser = yield* makeQueryClient();
      hydrate(browser, { ...snapshot, queries: decoded });
      expect(browser.getQueryData(key)).toStrictEqual({ value: "42" });
    })
);

describe("composable createHydrationRegistry", () => {
  it.effect(
    "flattens package registries alongside manual codecs, detects duplicate codecs, and rejects structural fakes",
    () =>
      Effect.gen(function* composesRegistries() {
        const rpcGroup = RpcGroup.make(
          Rpc.make("users.read", { success: Profile })
        );

        const httpApi = HttpApi.make("compose-http").add(
          HttpApiGroup.make("items").add(
            HttpApiEndpoint.get("get", "/items", { success: ServiceString })
          )
        );

        const extraGroup = RpcGroup.make(
          Rpc.make("extra.read", { success: Schema.String })
        );

        const rpcUtils = createRpcQueryUtils(rpcGroup, {
          client: makeUnusedRpcClient(rpcGroup),
        });

        const extraUtils = createRpcQueryUtils(extraGroup, {
          client: makeUnusedRpcClient(extraGroup),
          keyPrefix: ["extra"],
        });

        const itemKey = httpKey("compose-http", "items.get");
        const rpcReg = createContractHydrationRegistry(rpcGroup);
        const httpReg = createContractHydrationRegistry(httpApi);

        const customCodec = queryViewCodec(
          extraUtils.extra.read,
          "query",
          Schema.String
        );

        const combined = createHydrationRegistry([
          rpcReg,
          httpReg,
          customCodec,
        ]);

        const server = yield* makeQueryClient();
        const browser = yield* makeQueryClient();
        server.setQueryData(rpcUtils.users.read.queryKey(), profile);
        server.setQueryData(itemKey, "svc-item");
        server.setQueryData(extraUtils.extra.read.queryKey(), "extra-val");

        const snapshot = dehydrate(server);
        const encoded = yield* combined.encodeQueries(snapshot.queries);

        const decoded = yield* combined
          .decodeQueries(encoded)
          .pipe(Effect.provideService(DecodeSvc, { tag: "ok" }));

        hydrate(browser, { ...snapshot, queries: decoded });

        const duplicateManual = queryViewCodec(
          rpcUtils.users.read,
          "query",
          Profile
        );

        const fakeStructuralRegistry = {
          matches: () => true,
          encodeQueries: (q: Parameters<typeof rpcReg.encodeQueries>[0]) =>
            Effect.succeed(q),
          decodeQueries: (q: Parameters<typeof rpcReg.decodeQueries>[0]) =>
            Effect.succeed(q),
        };

        /* oxlint-disable typescript/no-unsafe-assignment */
        expect({
          rpcMatch: combined.matches(rpcUtils.users.read.queryKey()),
          httpMatch: combined.matches(itemKey),
          extraMatch: combined.matches(extraUtils.extra.read.queryKey()),
          rpcRestored: browser.getQueryData(rpcUtils.users.read.queryKey()),
          httpRestored: browser.getQueryData(itemKey),
          extraRestored: browser.getQueryData(extraUtils.extra.read.queryKey()),
          dupRegCode: captureThrown(HydrationCodecError, () => {
            createHydrationRegistry([rpcReg, rpcReg]);
          }).code,
          dupManualCode: captureThrown(HydrationCodecError, () => {
            createHydrationRegistry([rpcReg, duplicateManual]);
          }).code,
          fakeCode: captureThrown(HydrationCodecError, () => {
            createHydrationRegistry([fakeStructuralRegistry]);
          }).code,
        }).toStrictEqual({
          rpcMatch: true,
          httpMatch: true,
          extraMatch: true,
          rpcRestored: expect.any(Profile),
          httpRestored: "svc-item",
          extraRestored: "extra-val",
          dupRegCode: "DuplicateCodec",
          dupManualCode: "DuplicateCodec",
          fakeCode: "UnencodableSchema",
        });
        /* oxlint-enable typescript/no-unsafe-assignment */
      })
  );
});

it.effect(
  "round-trips versioned RPC and HTTP keys without restoring a legacy snapshot",
  () =>
    Effect.gen(function* roundTripVersionedKeys() {
      const group = RpcGroup.make(
        Rpc.make("directory.read", { success: Schema.String })
      );

      const api = HttpApi.make("directory").add(
        HttpApiGroup.make("entries").add(
          HttpApiEndpoint.get("read", "/entries", { success: Schema.Finite })
        )
      );

      const httpClient = yield* makeUnusedHttpClient(api);

      const regional = {
        keyPrefix: ["region", { id: 7, locale: "en" }],
      } as const;

      const local = {
        keyPrefix: ["region", { locale: "en", id: 7 }, "local"],
      } as const;

      const rpc = createRpcQueryUtils(group, {
        client: makeUnusedRpcClient(group),
        ...regional,
      });

      const regionHttp = createHttpApiQueryUtils(api, {
        client: httpClient,
        ...regional,
      });

      const localHttp = createHttpApiQueryUtils(api, {
        client: httpClient,
        ...local,
      });

      const rpcRegistry = createContractHydrationRegistry(group, {
        keyPrefix: ["region", { locale: "en", id: 7 }],
      });

      const regionRegistry = createContractHydrationRegistry(api, regional);
      const localRegistry = createContractHydrationRegistry(api, local);

      const registry = createHydrationRegistry([
        rpcRegistry,
        regionRegistry,
        localRegistry,
      ]);

      const directoryKey = rpc.directory.read.queryKey();
      const regionKey = regionHttp.entries.read.queryKey();
      const localKey = localHttp.entries.read.queryKey();

      const legacy = [
        "region",
        { id: 7, locale: "en" },
        "rpc",
        "directory",
        "read",
        "query",
      ];

      const server = yield* makeQueryClient();
      const browser = yield* makeQueryClient();
      server.setQueryData(directoryKey, "rpc");
      server.setQueryData(regionKey, 20);
      server.setQueryData(localKey, 40);
      server.setQueryData(legacy, "legacy");
      expect([
        rpcRegistry.matches(directoryKey),
        rpcRegistry.matches(regionKey),
        regionRegistry.matches(localKey),
        localRegistry.matches(regionKey),
      ]).toStrictEqual([true, false, false, false]);
      const codec = queryViewCodec(rpc.directory.read, "query", Schema.String);
      const incomplete = [...directoryKey.slice(0, -2), undefined, "query"];
      const extended = [...directoryKey, "local", "detail"];
      expect({
        legacy: registry.matches(legacy),
        incomplete: registry.matches(incomplete),
        direct: codec.matches(incomplete),
        extended: registry.matches(extended),
      }).toStrictEqual({
        legacy: false,
        incomplete: false,
        direct: false,
        extended: false,
      });

      yield* roundTripJson(registry, server, browser);
      expect([
        browser.getQueryData(directoryKey),
        browser.getQueryData(regionKey),
        browser.getQueryData(localKey),
        browser.getQueryData(legacy),
      ]).toStrictEqual(["rpc", 20, 40, undefined]);
    })
);
