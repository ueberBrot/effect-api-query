import { QueryClient } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as HttpApiTest from "effect/http-api/HttpApiTest";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  configureUtils,
  createContractHydrationRegistry,
  createHttpApiQueryUtils,
  EffectHttpApiQueryConfigError,
  EffectHttpApiQueryKeyError,
  createRpcQueryUtils,
} from "#effect-api-query";
import { acquireQueryOwner } from "#effect-api-query/advanced";

import {
  makeStubHttpClient,
  makeUnusedHttpClient,
} from "../fixtures/http-client";

const Api = HttpApi.make("test").add(
  HttpApiGroup.make("users").add(
    HttpApiEndpoint.get("get", "/users/:id", {
      params: { id: Schema.FiniteFromString },
      success: Schema.Struct({ id: Schema.Finite, name: Schema.String }),
    }),
    HttpApiEndpoint.post("create", "/users", {
      payload: Schema.Struct({ name: Schema.String }),
      success: Schema.Struct({ id: Schema.Finite, name: Schema.String }),
    }),
    HttpApiEndpoint.delete("remove", "/users/:id", {
      params: { id: Schema.FiniteFromString },
    })
  )
);

const Handlers = HttpApiBuilder.group(Api, "users", (handlers) =>
  handlers
    .handle("get", ({ params }) =>
      Effect.succeed({ id: params.id, name: "Ada" })
    )
    .handle("create", ({ payload }) =>
      Effect.succeed({ id: 2, name: payload.name })
    )
    .handle("remove", () => Effect.void)
);

const makeClient = HttpApiTest.groups(Api, ["users"]).pipe(
  Effect.provide(Layer.mergeAll(Handlers, HttpServer.layerServices))
);

describe(createHttpApiQueryUtils, () => {
  it("preserves inherited key prefix getters for utilities and hydration", () => {
    class TenantOptions {
      readonly #tenant = "tenant";

      get keyPrefix() {
        return [this.#tenant] as const;
      }
    }

    const group = RpcGroup.make(Rpc.make("read"));

    const rpc = createRpcQueryUtils(
      group,
      Object.assign(new TenantOptions(), {
        client: { read: () => Effect.void },
      })
    );

    const http = createHttpApiQueryUtils(
      HttpApi.make("empty"),
      Object.assign(new TenantOptions(), { client: {} })
    );

    const registry = createContractHydrationRegistry(
      group,
      new TenantOptions()
    );

    const key = rpc.read.queryKey();
    expect(key).toStrictEqual([
      'effect-api-query:v2:["tenant"]',
      "rpc",
      "read",
      null,
      "query",
    ]);
    expect(http.key()).toStrictEqual([
      'effect-api-query:v2:["tenant"]',
      "http",
      "empty",
    ]);
    expect(registry.matches(key)).toBe(true);
  });

  it("rejects sparse key prefixes through both adapters, including nested arrays", () => {
    const sparse = ["app", "tenant"] as const;
    Reflect.deleteProperty(sparse, 1);

    for (const keyPrefix of [sparse, ["app", sparse] as const]) {
      expect(() =>
        createHttpApiQueryUtils(HttpApi.make("empty"), {
          client: {},
          keyPrefix,
        })
      ).toThrow(
        expect.objectContaining({
          _tag: "EffectHttpApiQueryConfigError",
          code: "InvalidKeyPrefix",
        })
      );
      expect(() =>
        createRpcQueryUtils(RpcGroup.make(), {
          client: () => {
            throw new Error("Empty RPC group has no callable methods");
          },
          keyPrefix,
        })
      ).toThrow(
        expect.objectContaining({
          _tag: "EffectRpcQueryConfigError",
          code: "InvalidKeyPrefix",
        })
      );
    }
  });

  it("rejects a ready client without endpoint functions when the tree is built", () => {
    const client = Effect.runSync(makeUnusedHttpClient(Api));
    const stringClient = { client };
    Reflect.set(stringClient, "client", "client");
    expect(() => createHttpApiQueryUtils(Api, stringClient)).toThrow(
      expect.objectContaining({
        _tag: "EffectHttpApiQueryConfigError",
        code: "InvalidHttpClient",
        apiId: "test",
      })
    );
    const emptyClient = { client };
    Reflect.set(emptyClient, "client", {});
    expect(() => createHttpApiQueryUtils(Api, emptyClient)).toThrow(
      expect.objectContaining({
        _tag: "EffectHttpApiQueryConfigError",
        code: "InvalidHttpClient",
        groupId: "users",
        endpoint: "get",
      })
    );

    const inherited = HttpApi.make("inherited").add(
      HttpApiGroup.make("names").add(
        HttpApiEndpoint.get("toString", "/name", { success: Schema.String })
      )
    );

    expect(() =>
      createHttpApiQueryUtils(inherited, {
        // @ts-expect-error Runtime validation rejects inherited Object.prototype methods.
        client: { names: {} },
      })
    ).toThrow(
      expect.objectContaining({
        code: "InvalidHttpClient",
        endpoint: "toString",
      })
    );
    expect(() =>
      // @ts-expect-error Runtime validation rejects options without a layer or client.
      createHttpApiQueryUtils(Api, { baseUrl: "https://example.test" })
    ).toThrow("Pass a `layer`, or a ready HttpApiClient as `client`");
    const users = { ...client.users };
    Reflect.set(users, "remove", "not-a-function");
    expect(() => createHttpApiQueryUtils(Api, { client: { users } })).toThrow(
      expect.objectContaining({
        _tag: "EffectHttpApiQueryConfigError",
        code: "InvalidHttpClient",
        endpoint: "remove",
      })
    );
  });

  it("executes decoded reads and writes through the real HTTP pipeline and QueryClient", async () => {
    const scope = Scope.makeUnsafe();

    const client = await Effect.runPromise(
      makeClient.pipe(Effect.provideService(Scope.Scope, scope))
    );

    const utils = createHttpApiQueryUtils(Api, {
      client,
      keyPrefix: ["shared"],
    });

    const queryClient = new QueryClient();

    try {
      await expect(
        queryClient.query(
          utils.users.get.queryOptions({
            // @ts-expect-error Runtime execution ignores a caller-supplied response mode.
            input: {
              params: { id: 1 },
              responseMode: "response-only",
            },
          })
        )
      ).resolves.toStrictEqual({ id: 1, name: "Ada" });

      const mutation = queryClient
        .getMutationCache()
        .build(queryClient, utils.users.create.mutationOptions());

      await expect(
        mutation.execute({
          payload: { name: "Grace" },
          // @ts-expect-error Runtime execution ignores a caller-supplied response mode.
          responseMode: "decoded-and-response",
        })
      ).resolves.toStrictEqual({
        id: 2,
        name: "Grace",
      });
      await expect(
        queryClient.query(
          utils.users.remove.queryOptions({ input: { params: { id: 1 } } })
        )
      ).resolves.toBeNull();
      await expect(
        queryClient
          .getMutationCache()
          .build(queryClient, utils.users.remove.mutationOptions())
          .execute({ params: { id: 1 } })
      ).resolves.toBeUndefined();
      expect(
        utils.users.get.queryKey({ input: { params: { id: 1 } } })
      ).toStrictEqual([
        'effect-api-query:v2:["shared"]',
        "http",
        "test",
        "users",
        "get",
        null,
        "query",
        { params: { id: "1" } },
      ]);
    } finally {
      queryClient.clear();
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }
  });

  it("rejects a leaf without queries as an invalidation target", () => {
    const uploads = HttpApi.make("uploads").add(
      HttpApiGroup.make("files").add(
        HttpApiEndpoint.post("upload", "/upload", {
          payload: Schema.Struct({ file: Schema.String }).pipe(
            HttpApiSchema.asMultipart()
          ),
        })
      )
    );

    const { files } = createHttpApiQueryUtils(uploads, {
      client: Effect.runSync(makeUnusedHttpClient(uploads)),
    });

    expect(() =>
      configureUtils(files.upload, {
        // @ts-expect-error A leaf without queries is not a target.
        mutation: { invalidates: [files.upload] },
      })
    ).toThrow("invalidates accepts utility trees");
  });

  it("retains buffered multipart mutations and omits streaming endpoints and empty groups", () => {
    const streaming = HttpApiEndpoint.get("mixed", "/mixed", {
      success: [
        Schema.String,
        HttpApiSchema.StreamUint8Array({
          contentType: "application/octet-stream",
        }),
      ],
    });

    const wrapped = HttpApiEndpoint.get("wrapped", "/wrapped", {
      success: HttpApiSchema.WithHeaders(HttpApiSchema.StreamUint8Array(), {}),
    });

    const multipart = HttpApiEndpoint.post("upload", "/upload", {
      payload: [
        Schema.Struct({ title: Schema.String }),
        Schema.Struct({ file: Schema.String }).pipe(
          HttpApiSchema.asMultipart()
        ),
      ],
    });

    const multipartStream = HttpApiEndpoint.post(
      "uploadStream",
      "/upload-stream",
      {
        payload: Schema.Struct({ file: Schema.String }).pipe(
          HttpApiSchema.asMultipartStream()
        ),
      }
    );

    const brandedMultipart = HttpApiEndpoint.post(
      "brandedUpload",
      "/branded-upload",
      {
        payload: Schema.Struct({ file: Schema.String }).pipe(
          HttpApiSchema.asMultipart(),
          Schema.brand("test/Upload")
        ),
      }
    );

    const mixed = HttpApi.make("mixed").add(
      HttpApiGroup.make("uploads").add(
        streaming,
        wrapped,
        multipart,
        multipartStream,
        brandedMultipart
      ),
      HttpApiGroup.make("empty").add(streaming, wrapped, multipartStream),
      HttpApiGroup.make("kept").add(
        HttpApiEndpoint.get("read", "/read", { success: Schema.String }),
        streaming
      )
    );

    const utils = createHttpApiQueryUtils(mixed, {
      client: Effect.runSync(makeUnusedHttpClient(mixed)),
      keyPrefix: ["test"],
    });

    expect(Object.keys(utils)).toStrictEqual([
      "key",
      "queryFilter",
      "uploads",
      "kept",
    ]);
    expect(Object.keys(utils.uploads)).toStrictEqual([
      "key",
      "queryFilter",
      "upload",
      "brandedUpload",
    ]);
    expect("queryFilter" in utils.uploads.upload).toBe(false);
    expect(utils.uploads.upload.mutationKey()).toStrictEqual([
      'effect-api-query:v2:["test"]',
      "http",
      "mixed",
      "uploads",
      "upload",
      null,
      "mutation",
    ]);
    expect(Object.keys(utils.kept)).toStrictEqual([
      "key",
      "queryFilter",
      "read",
    ]);
  });

  it("rejects contradictory multipart brands and encoding atomically", () => {
    const contradictory = [
      Schema.Struct({ file: Schema.String }).pipe(
        HttpApiSchema.asMultipart(),
        HttpApiSchema.asJson()
      ),
      Schema.Struct({ file: Schema.String }).pipe(
        HttpApiSchema.asMultipart(),
        Schema.brand("test/Upload"),
        HttpApiSchema.asJson()
      ),
      Schema.Struct({ file: Schema.String }).pipe(
        HttpApiSchema.asMultipart(),
        HttpApiSchema.asMultipartStream()
      ),
      Schema.Struct({ file: Schema.String }).annotate({
        "~httpApiEncoding": {
          _tag: "Multipart",
          mode: "buffered",
          contentType: "multipart/form-data",
        },
      }),
      Schema.Struct({ file: Schema.String })
        .pipe(HttpApiSchema.asMultipartStream())
        .annotate({
          "~httpApiEncoding": {
            _tag: "Multipart",
            mode: "buffered",
            contentType: "multipart/form-data",
          },
        }),
    ];

    for (const payload of contradictory) {
      const api = HttpApi.make("invalid").add(
        HttpApiGroup.make("files").add(
          HttpApiEndpoint.get("read", "/read", { success: Schema.String }),
          HttpApiEndpoint.post("upload", "/upload", { payload })
        )
      );

      expect(() =>
        createHttpApiQueryUtils(api, {
          client: Effect.runSync(makeUnusedHttpClient(api)),
          keyPrefix: ["test"],
        })
      ).toThrow(
        expect.objectContaining({
          _tag: "EffectHttpApiQueryConfigError",
          code: "UnsupportedEndpointMetadata",
          apiId: "invalid",
          groupId: "files",
          endpoint: "upload",
          method: "POST",
        })
      );
    }
  });

  it("omits streaming request bodies, ambiguous stream responses, and protocol upgrades", () => {
    const unsupported = [
      HttpApiEndpoint.post("uploadBytes", "/upload-bytes", {
        payload: HttpApiSchema.StreamUint8Array(),
        success: Schema.String,
      }),
      HttpApiEndpoint.post("uploadNdjson", "/upload-ndjson", {
        payload: HttpApiSchema.StreamNdjson({ schema: Schema.String }),
        success: Schema.String,
      }),
      HttpApiEndpoint.post("mixedUpload", "/mixed-upload", {
        payload: [
          Schema.Struct({ name: Schema.String }),
          HttpApiSchema.StreamNdjson({ schema: Schema.String }),
        ],
        success: Schema.String,
      }),
      HttpApiEndpoint.post("multipartUpload", "/multipart-upload", {
        payload: [
          Schema.Struct({ file: Schema.String }).pipe(
            HttpApiSchema.asMultipart()
          ),
          HttpApiSchema.StreamNdjson({ schema: Schema.String }),
        ],
      }),
      HttpApiEndpoint.post("duplex", "/duplex", {
        payload: HttpApiSchema.StreamUint8Array(),
        success: HttpApiSchema.StreamSse({ data: Schema.String }),
      }),
      HttpApiEndpoint.get("mixedNdjson", "/mixed-ndjson", {
        success: [
          Schema.String,
          HttpApiSchema.StreamNdjson({ schema: Schema.String }),
        ],
      }),
      HttpApiEndpoint.post("multipartNdjson", "/multipart-ndjson", {
        payload: Schema.Struct({ name: Schema.String }).pipe(
          HttpApiSchema.asMultipart()
        ),
        success: HttpApiSchema.StreamNdjson({ schema: Schema.String }),
      }),
      HttpApiEndpoint.get("upgrade", "/upgrade", {
        success: HttpApiSchema.Upgrade({ protocol: "tcp" }),
      }),
    ] as const;

    const api = HttpApi.make("resource-bodies").add(
      HttpApiGroup.make("views").add(
        HttpApiEndpoint.get("read", "/read", { success: Schema.String }),
        HttpApiEndpoint.get("events", "/events", {
          success: HttpApiSchema.StreamSse({ data: Schema.String }),
        }),
        ...unsupported
      ),
      HttpApiGroup.make("omitted").add(...unsupported)
    );

    const utils = createHttpApiQueryUtils(api, {
      client: Effect.runSync(makeUnusedHttpClient(api)),
      keyPrefix: ["test"],
    });

    expect(Object.keys(utils)).toStrictEqual(["key", "queryFilter", "views"]);
    expect(Object.keys(utils.views)).toStrictEqual([
      "key",
      "queryFilter",
      "read",
      "events",
    ]);
  });

  it("projects literal identifiers and top-level inputless endpoints without splitting dots", async () => {
    const api = HttpApi.make("literal.api").add(
      HttpApiGroup.make("users.v1").add(
        HttpApiEndpoint.get("read.one", "/one", { success: Schema.String })
      ),
      HttpApiGroup.make("health.group", { topLevel: true }).add(
        HttpApiEndpoint.get("health.check", "/health", {
          success: Schema.String,
        })
      )
    );

    const client = Effect.runSync(
      makeStubHttpClient(api, (request) =>
        Response.json(request.url.endsWith("/one") ? "one" : "healthy")
      )
    );

    const read = vi.spyOn(client["users.v1"], "read.one");
    const health = vi.spyOn(client, "health.check");

    const utils = createHttpApiQueryUtils(api, {
      client,
      keyPrefix: ["test"],
    });

    const queryClient = new QueryClient();

    try {
      await expect(
        queryClient.query(utils["users.v1"]["read.one"].queryOptions())
      ).resolves.toBe("one");
      await expect(
        queryClient.query(utils["health.check"].queryOptions())
      ).resolves.toBe("healthy");
      expect([...read.mock.calls, ...health.mock.calls]).toStrictEqual([
        [{ responseMode: "decoded-only" }],
        [{ responseMode: "decoded-only" }],
      ]);
      expect(utils["health.check"].queryKey()).toStrictEqual([
        'effect-api-query:v2:["test"]',
        "http",
        "literal.api",
        "health.check",
        null,
        "query",
      ]);
    } finally {
      queryClient.clear();
    }
  });

  it("rejects reserved paths and top-level collisions before constructing utilities", () => {
    const reservedGroup = HttpApi.make("invalid").add(
      HttpApiGroup.make("key").add(HttpApiEndpoint.get("read", "/read"))
    );

    const reservedEndpoint = HttpApi.make("invalid").add(
      HttpApiGroup.make("safe").add(HttpApiEndpoint.get("constructor", "/read"))
    );

    const emptyIdentifiers = HttpApi.make("invalid").add(
      HttpApiGroup.make("", { topLevel: true }).add(
        HttpApiEndpoint.get("", "/read")
      )
    );

    for (const [api, client] of [
      [reservedGroup, Effect.runSync(makeUnusedHttpClient(reservedGroup))],
      [
        reservedEndpoint,
        Effect.runSync(makeUnusedHttpClient(reservedEndpoint)),
      ],
      [
        emptyIdentifiers,
        Effect.runSync(makeUnusedHttpClient(emptyIdentifiers)),
      ],
    ] as const) {
      expect(() =>
        createHttpApiQueryUtils(api, {
          client,
          keyPrefix: ["test"],
        })
      ).toThrow(expect.objectContaining({ code: "InvalidEndpointPath" }));
    }

    const topLevel = HttpApiGroup.make("top", { topLevel: true }).add(
      HttpApiEndpoint.get("users", "/top")
    );

    const nested = HttpApiGroup.make("users").add(
      HttpApiEndpoint.get("read", "/users")
    );

    for (const groups of [
      [topLevel, nested],
      [nested, topLevel],
    ] as const) {
      const api = HttpApi.make("collision").add(...groups);
      expect(() =>
        createHttpApiQueryUtils(api, {
          client: Effect.runSync(makeUnusedHttpClient(api)),
          keyPrefix: ["test"],
        })
      ).toThrow(
        expect.objectContaining({
          code: "EndpointPathCollision",
          apiId: "collision",
          groupId: groups[1].identifier,
          endpoint: groups[1] === topLevel ? "users" : "read",
        })
      );
      const nullClient = { client: Effect.runSync(makeUnusedHttpClient(api)) };
      Reflect.set(nullClient, "client", null);
      expect(() => createHttpApiQueryUtils(api, nullClient)).toThrow(
        expect.objectContaining({ code: "EndpointPathCollision" })
      );
    }

    const duplicate = HttpApi.make("duplicate").add(
      topLevel,
      HttpApiGroup.make("another", { topLevel: true }).add(
        HttpApiEndpoint.get("users", "/another")
      )
    );

    expect(() =>
      createHttpApiQueryUtils(duplicate, {
        client: Effect.runSync(makeUnusedHttpClient(duplicate)),
        keyPrefix: ["test"],
      })
    ).toThrow(EffectHttpApiQueryConfigError);
  });

  it("requires custom keys for multiple payload alternatives and reports encoder failures", () => {
    const api = HttpApi.make("keys").add(
      HttpApiGroup.make("forms", { topLevel: true }).add(
        HttpApiEndpoint.post("submit", "/submit", {
          payload: [Schema.String, Schema.Finite],
          success: Schema.String,
        })
      )
    );

    expect(() =>
      // @ts-expect-error Runtime validation requires a key encoder for payload alternatives.
      createHttpApiQueryUtils(api, {
        client: Effect.runSync(makeUnusedHttpClient(api)),
        keyPrefix: ["test"],
      })
    ).toThrow(
      expect.objectContaining({
        code: "MissingKeyEncoder",
        apiId: "keys",
        groupId: "forms",
        endpoint: "submit",
      })
    );

    const utils = createHttpApiQueryUtils(api, {
      client: Effect.runSync(makeUnusedHttpClient(api)),
      keyPrefix: ["test"],
      keyEncoders: { forms: { submit: ({ payload }) => ({ payload }) } },
    });

    expect(utils.submit.queryKey({ input: { payload: "yes" } })).toStrictEqual([
      'effect-api-query:v2:["test"]',
      "http",
      "keys",
      "submit",
      null,
      "query",
      { payload: "yes" },
    ]);
    const cause = new Error("encoder");

    const invalid = createHttpApiQueryUtils(api, {
      client: Effect.runSync(makeUnusedHttpClient(api)),
      keyPrefix: ["test"],
      keyEncoders: {
        forms: {
          submit: () => {
            throw cause;
          },
        },
      },
    });

    expect(() => invalid.submit.queryKey({ input: { payload: 1 } })).toThrow(
      expect.objectContaining({
        _tag: "EffectHttpApiQueryKeyError",
        code: "KeyEncoderFailed",
        cause,
      })
    );
    expect(() => invalid.submit.queryKey({ input: { payload: 1 } })).toThrow(
      EffectHttpApiQueryKeyError
    );
  });

  it("labels all declared request fields in keys and reports synchronous key failures", () => {
    const api = HttpApi.make("labels").add(
      HttpApiGroup.make("users").add(
        HttpApiEndpoint.post("save", "/users/:id", {
          params: { id: Schema.FiniteFromString },
          query: { page: Schema.FiniteFromString },
          headers: { "x-version": Schema.FiniteFromString },
          payload: Schema.Struct({ name: Schema.String }),
        })
      )
    );

    const utils = createHttpApiQueryUtils(api, {
      client: Effect.runSync(makeUnusedHttpClient(api)),
      keyPrefix: ["test"],
    });

    const input = {
      params: { id: 1 },
      query: { page: 2 },
      headers: { "x-version": 3 },
      payload: { name: "Ada" },
    };

    const key = utils.users.save.queryKey({ input });
    expect(key.at(-1)).toStrictEqual({
      params: { id: "1" },
      query: { page: "2" },
      headers: { "x-version": "3" },
      payload: { name: "Ada" },
    });
    input.payload.name = "Grace";
    expect(key.at(-1)).toMatchObject({ payload: { name: "Ada" } });
    expect(() =>
      utils.users.save.queryKey({
        // @ts-expect-error Runtime request encoding rejects a non-numeric id.
        input: { ...input, params: { id: "raw" } },
      })
    ).toThrow(
      expect.objectContaining({
        code: "RequestEncodingFailed",
        endpoint: "save",
      })
    );

    const unsafe = createHttpApiQueryUtils(api, {
      client: Effect.runSync(makeUnusedHttpClient(api)),
      keyPrefix: ["test"],
      keyEncoders: { users: { save: () => Number.NaN } },
    });

    expect(() => unsafe.users.save.queryKey({ input })).toThrow(
      expect.objectContaining({ code: "InvalidKeyValue" })
    );
  });

  it("rejects an undefined key prefix", () => {
    expect(() =>
      createHttpApiQueryUtils(Api, {
        client: Effect.runSync(makeUnusedHttpClient(Api)),
        // @ts-expect-error Runtime validation rejects an explicit undefined key prefix.
        keyPrefix: undefined,
      })
    ).toThrow(expect.objectContaining({ code: "InvalidKeyPrefix" }));
  });

  it("runs metadata queries on the receiver of an object runtime", async () => {
    const client = await Effect.runPromise(Effect.scoped(makeClient));
    const queryClient = new QueryClient();
    let observedTag: string | undefined;

    const runtime = {
      tag: "http-object-runtime",
      async runPromiseExit<A, E>(
        effect: Effect.Effect<A, E>,
        options?: { readonly signal?: AbortSignal }
      ) {
        observedTag = this.tag;

        return await Effect.runPromiseExit(effect, options);
      },
    };

    const utils = createHttpApiQueryUtils(Api, { client, runtime });

    try {
      const metadata = await queryClient.query(
        utils.users.get.metadataOptions({ input: { params: { id: 6 } } })
      );

      expect({ data: metadata.data, observedTag }).toStrictEqual({
        data: { id: 6, name: "Ada" },
        observedTag: "http-object-runtime",
      });
    } finally {
      queryClient.clear();
    }
  });

  it("stops metadata queries when their query owner retires", async () => {
    const client = await Effect.runPromise(Effect.scoped(makeClient));
    const utils = createHttpApiQueryUtils(Api, { client });

    const owner = await acquireQueryOwner(
      async (setup) => await Promise.resolve(setup.trackUtils(utils))
    );

    const { get } = owner.resources.users;

    const metadata = await owner.queryClient.query(
      get.metadataOptions({ input: { params: { id: 7 } } })
    );

    expect(metadata.data).toStrictEqual({ id: 7, name: "Ada" });
    await owner.dispose();
    await expect(
      owner.queryClient.query(
        get.metadataOptions({ input: { params: { id: 8 } }, retry: false })
      )
    ).rejects.toThrow("retired");
  });
});
