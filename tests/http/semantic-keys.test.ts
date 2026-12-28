import { describe, it } from "@effect/vitest";
import { dehydrate, QueryClient } from "@tanstack/query-core";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as HttpApiTest from "effect/http-api/HttpApiTest";
import * as Headers from "effect/http/Headers";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { expect } from "vite-plus/test";

import {
  createContractHydrationRegistry,
  createHttpApiQueryUtils,
} from "#effect-api-query";
import type { JsonValue } from "#effect-api-query";

import { makeUnusedHttpClient } from "../fixtures/http-client";

const expectMissingEncoder = (build: () => void) => {
  expect(build).toThrow(expect.objectContaining({ code: "MissingKeyEncoder" }));
};

const buildSecretRead = (part: string, schema: Schema.Top) => {
  const contract = HttpApi.make("secrets")
    .annotate(HttpApi.RedactedNames, {
      params: ["token"],
      query: ["token"],
      headers: ["token"],
    })
    .add(
      HttpApiGroup.make("requests").add(
        HttpApiEndpoint.get("read", "/read", { [part]: schema })
      )
    );

  return createHttpApiQueryUtils(contract, {
    client: Effect.runSync(makeUnusedHttpClient(contract)),
  }).requests.read;
};

const SavePayload = Schema.NullOr(
  Schema.Struct({
    nested: Schema.Struct({
      absent: Schema.optional(Schema.String),
      kept: Schema.Array(Schema.Finite),
    }),
  })
);

const api = HttpApi.make("keys").add(
  HttpApiGroup.make("requests").add(
    HttpApiEndpoint.post("save", "/save", {
      query: { filter: Schema.optional(Schema.String) },
      headers: Schema.Record(Schema.String, Schema.UndefinedOr(Schema.String)),
      payload: SavePayload,
    })
  )
);

const HeaderName = Schema.String.check(Schema.isPattern(/^x-[a-z]{1,6}$/u));
const encodePayload = Schema.encodeSync(Schema.toCodecJson(SavePayload));
const parseJson = Schema.decodeSync(Schema.fromJsonString(Schema.Json));

const wirePayload = (payload: typeof SavePayload.Type) =>
  parseJson(JSON.stringify(encodePayload(payload)));

const definedHeaders = (
  headers: Readonly<Record<string, string | undefined>>
) =>
  Object.fromEntries(
    Object.entries(headers).filter(([, value]) => value !== undefined)
  );

const utils = createHttpApiQueryUtils(api, {
  client: Effect.runSync(makeUnusedHttpClient(api)),
  keyPrefix: ["test"],
});

const encodeTestKey = (encode: () => JsonValue) =>
  createHttpApiQueryUtils(api, {
    client: Effect.runSync(makeUnusedHttpClient(api)),
    keyPrefix: ["test"],
    keyEncoders: { requests: { save: encode } },
  });

describe("HTTP semantic keys", () => {
  it("uses the same request parse options as the ready client", async () => {
    const query = { id: Schema.String.check(Schema.isMinLength(2)) };

    const contract = HttpApi.make("parse-options").add(
      HttpApiGroup.make("requests")
        .add(
          HttpApiEndpoint.get("strict", "/strict", {
            query,
            success: Schema.String,
          }),
          HttpApiEndpoint.get("relaxed", "/relaxed", {
            query,
            success: Schema.String,
          }).annotate(HttpApi.QueryParseOptions, { disableChecks: true })
        )
        .annotate(HttpApi.ParseOptions, { onExcessProperty: "error" })
    );

    const client = await Effect.runPromise(makeUnusedHttpClient(contract));

    const http = createHttpApiQueryUtils(contract, {
      client,
      keyPrefix: ["parse-options"],
    });

    const invalid = { query: { id: "valid", extra: true } };
    expect(() => http.requests.strict.queryKey({ input: invalid })).toThrow(
      "Could not encode the HTTP key"
    );
    expect(
      http.requests.relaxed.queryKey({ input: { query: { id: "x" } } }).at(-1)
    ).toStrictEqual({ query: { id: "x" } });
  });

  it("preserves singleton and multi-value arrays in GET and form-urlencoded payloads", async () => {
    const fields = Schema.Struct({ values: Schema.Array(Schema.String) });

    const contract = HttpApi.make("array-payloads").add(
      HttpApiGroup.make("formats", { topLevel: true }).add(
        HttpApiEndpoint.get("search", "/search", {
          payload: fields.fields,
          success: Schema.Array(Schema.String),
        }),
        HttpApiEndpoint.post("form", "/form", {
          payload: fields.pipe(HttpApiSchema.asFormUrlEncoded()),
          success: Schema.Array(Schema.String),
        })
      )
    );

    const handlers = HttpApiBuilder.group(contract, "formats", (group) =>
      group
        .handle("search", ({ payload }) => Effect.succeed(payload.values))
        .handle("form", ({ payload }) => Effect.succeed(payload.values))
    );

    const scope = Scope.makeUnsafe();

    const client = await Effect.runPromise(
      HttpApiTest.groups(contract, ["formats"]).pipe(
        Effect.provide(Layer.mergeAll(handlers, HttpServer.layerServices)),
        Effect.provideService(Scope.Scope, scope)
      )
    );

    const http = createHttpApiQueryUtils(contract, {
      client,
      keyPrefix: ["array-payloads"],
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    try {
      await Promise.all(
        [["one"], ["one", "two"]].map(async (values) => {
          await expect(
            queryClient.query(
              http.search.queryOptions({ input: { payload: { values } } })
            )
          ).resolves.toStrictEqual(values);
          await expect(
            queryClient.query(
              http.form.queryOptions({ input: { payload: { values } } })
            )
          ).resolves.toStrictEqual(values);
        })
      );
    } finally {
      queryClient.clear();
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }
  });

  it("reuses equivalent requests and partitions every result-affecting request part", async () => {
    const contract = HttpApi.make("cache").add(
      HttpApiGroup.make("requests").add(
        HttpApiEndpoint.post("read", "/:id", {
          params: { id: Schema.FiniteFromString },
          query: { filter: Schema.optional(Schema.String) },
          headers: Schema.Record(
            Schema.String,
            Schema.UndefinedOr(Schema.String)
          ),
          payload: Schema.Struct({ name: Schema.String }),
          success: Schema.String,
        })
      )
    );

    let calls = 0;

    const handlers = HttpApiBuilder.group(contract, "requests", (group) =>
      group.handle("read", ({ params, query, payload, headers }) => {
        calls += 1;

        return Effect.succeed(
          JSON.stringify([
            params.id,
            query.filter,
            payload.name,
            headers["x-locale"],
          ])
        );
      })
    );

    const scope = Scope.makeUnsafe();

    const client = await Effect.runPromise(
      HttpApiTest.groups(contract, ["requests"]).pipe(
        Effect.provide(Layer.mergeAll(handlers, HttpServer.layerServices)),
        Effect.provideService(Scope.Scope, scope)
      )
    );

    const http = createHttpApiQueryUtils(contract, {
      client,
      keyPrefix: ["test"],
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } },
    });

    const input = {
      params: { id: 1 },
      query: {},
      headers: { "X-Locale": "en" },
      payload: { name: "Ada" },
    };

    try {
      const read = async (
        request: Parameters<typeof http.requests.read.queryKey>[0]["input"]
      ) =>
        await queryClient.query(
          http.requests.read.queryOptions({ input: request })
        );

      const original = await read(input);

      const equivalent = await read({
        ...input,
        query: { filter: undefined },
        headers: { "x-locale": "en" },
      });

      expect({ original, equivalent, calls }).toStrictEqual({
        original: '[1,null,"Ada","en"]',
        equivalent: '[1,null,"Ada","en"]',
        calls: 1,
      });

      const results = {
        params: await read({ ...input, params: { id: 2 } }),
        query: await read({ ...input, query: { filter: "active" } }),
        payload: await read({ ...input, payload: { name: "Grace" } }),
        headers: await read({ ...input, headers: { "X-Locale": "de" } }),
      };

      expect({ results, calls }).toStrictEqual({
        results: {
          params: '[2,null,"Ada","en"]',
          query: '[1,"active","Ada","en"]',
          payload: '[1,null,"Grace","en"]',
          headers: '[1,null,"Ada","de"]',
        },
        calls: 5,
      });
    } finally {
      queryClient.clear();
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }
  });

  it("encodes text, form, URL payloads, and binary requests through the ready client", async () => {
    const fields = Schema.Struct({
      page: Schema.FiniteFromString,
      filter: Schema.optional(Schema.String),
    });

    const contract = HttpApi.make("formats").add(
      HttpApiGroup.make("formats", { topLevel: true }).add(
        HttpApiEndpoint.post("text", "/text", {
          payload: Schema.FiniteFromString.pipe(HttpApiSchema.asText()),
          success: Schema.Finite,
        }),
        HttpApiEndpoint.post("form", "/form", {
          payload: fields.pipe(HttpApiSchema.asFormUrlEncoded()),
          success: Schema.Finite,
        }),
        HttpApiEndpoint.get("search", "/search", {
          payload: fields.fields,
          query: { sort: Schema.String },
          success: Schema.String,
        }),
        HttpApiEndpoint.post("binary", "/binary", {
          payload: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
          success: Schema.Finite,
        })
      )
    );

    const handlers = HttpApiBuilder.group(contract, "formats", (group) =>
      group
        .handle("text", ({ payload }) => Effect.succeed(payload))
        .handle("form", ({ payload }) => Effect.succeed(payload.page))
        .handle("search", ({ payload, query }) =>
          Effect.succeed(`${payload.page}:${query.sort}`)
        )
        .handle("binary", ({ payload }) => {
          const [firstByte] = payload;

          if (firstByte === undefined) {
            return Effect.die(new Error("Expected a nonempty binary payload"));
          }

          return Effect.succeed(firstByte);
        })
    );

    const scope = Scope.makeUnsafe();

    const client = await Effect.runPromise(
      HttpApiTest.groups(contract, ["formats"]).pipe(
        Effect.provide(Layer.mergeAll(handlers, HttpServer.layerServices)),
        Effect.provideService(Scope.Scope, scope)
      )
    );

    const http = createHttpApiQueryUtils(contract, {
      client,
      keyPrefix: ["formats"],
      keyEncoders: {
        formats: { binary: ({ payload }) => ({ bytes: [...payload] }) },
      },
    });

    const queryClient = new QueryClient();

    try {
      expect({
        key: http.text.queryKey({ input: { payload: 42 } }).at(-1),
        data: await queryClient.query(
          http.text.queryOptions({ input: { payload: 42 } })
        ),
      }).toStrictEqual({ key: { payload: "42" }, data: 42 });
      expect({
        key: http.form
          .queryKey({ input: { payload: { page: 2, filter: undefined } } })
          .at(-1),
        data: await queryClient.query(
          http.form.queryOptions({ input: { payload: { page: 2 } } })
        ),
      }).toStrictEqual({ key: { payload: { page: "2" } }, data: 2 });
      const search = { payload: { page: 3 }, query: { sort: "name" } };
      expect({
        key: http.search.queryKey({ input: search }).at(-1),
        data: await queryClient.query(
          http.search.queryOptions({ input: search })
        ),
      }).toStrictEqual({
        key: { payload: { page: "3" }, query: { sort: "name" } },
        data: "3:name",
      });
      await expect(
        queryClient.query(
          http.binary.queryOptions({ input: { payload: new Uint8Array([7]) } })
        )
      ).resolves.toBe(7);

      const defaults = createHttpApiQueryUtils(contract, {
        client,
        keyPrefix: ["default"],
      });

      expect(() =>
        defaults.binary.queryKey({ input: { payload: new Uint8Array([7]) } })
      ).toThrow(expect.objectContaining({ code: "InvalidKeyValue" }));
    } finally {
      queryClient.clear();
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }
  });

  it.prop(
    "places the HTTP namespace, API identifier, group, endpoint, view and request input slots identically across keys and hydration",
    { prefix: Schema.NonEmptyArray(Schema.String), id: Schema.String },
    ({ prefix, id }) => {
      const layoutApi = HttpApi.make("layout")
        .add(
          HttpApiGroup.make("users").add(
            HttpApiEndpoint.get("read", "/users", {
              query: { id: Schema.String },
              success: Schema.String,
            })
          )
        )
        .add(
          HttpApiGroup.make("system", { topLevel: true }).add(
            HttpApiEndpoint.get("health", "/health", {
              success: Schema.String,
            })
          )
        );

      const layout = createHttpApiQueryUtils(layoutApi, {
        client: Effect.runSync(makeUnusedHttpClient(layoutApi)),
        keyPrefix: prefix,
      });

      const registry = createContractHydrationRegistry(layoutApi, {
        keyPrefix: prefix,
        views: { metadata: { headers: [] } },
      });

      const input = { query: { id } };
      const [namespace] = layout.key();
      const root = [namespace, "http", "layout"];
      const read = [...root, "users", "read", null];

      const keys = {
        query: layout.users.read.queryKey({ input }),
        metadata: layout.users.read.metadataKey({ input }),
        health: layout.health.queryKey(),
      };

      expect({
        branch: layout.users.key(),
        keys,
        hydrated: Object.values(keys).every(registry.matches),
      }).toStrictEqual({
        branch: [...root, "users"],
        keys: {
          query: [...read, "query", input],
          metadata: [...read, "metadata", input],
          health: [...root, "health", null, "query"],
        },
        hydrated: true,
      });
    }
  );

  it.prop(
    "keys requests by defined query and header members, lowercase header names, and the JSON wire payload without changing the input",
    {
      filter: Schema.optional(Schema.String),
      headers: Schema.Record(HeaderName, Schema.UndefinedOr(Schema.String)),
      payload: SavePayload,
      spelling: Schema.Literals(["lower", "upper", "both"]),
    },
    ({ filter, headers, payload, spelling }) => {
      const upper = Object.fromEntries(
        Object.entries(headers).map(([name, value]) => [
          name.toUpperCase(),
          value,
        ])
      );

      const sent = {
        lower: headers,
        upper,
        both: { ...upper, ...headers },
      }[spelling];

      const input = structuredClone({
        query: { filter },
        headers: sent,
        payload,
      });

      const before = structuredClone(input);
      const key = utils.requests.save.queryKey({ input });
      const request = key.at(-1);

      expect({
        request,
        input,
        keyFrozen: [key, request].every(Object.isFrozen),
        inputFrozen: [
          input,
          input.query,
          input.headers,
          input.payload?.nested.kept ?? [],
        ].some(Object.isFrozen),
      }).toStrictEqual({
        request: {
          query: filter === undefined ? {} : { filter },
          headers: definedHeaders(headers),
          payload: wirePayload(payload),
        },
        input: before,
        keyFrozen: true,
        inputFrozen: false,
      });
    }
  );

  it("canonicalizes duplicate case-variant structured headers before collision detection", () => {
    const contract = HttpApi.make("structured-headers").add(
      HttpApiGroup.make("requests").add(
        HttpApiEndpoint.get("read", "/read", {
          headers: Schema.Record(Schema.String, Schema.Unknown),
        })
      )
    );

    const http = createHttpApiQueryUtils(contract, {
      client: Effect.runSync(makeUnusedHttpClient(contract)),
      keyPrefix: ["test"],
    });

    const reorderedKey = http.requests.read.queryKey({
      input: {
        headers: {
          "X-Meta": {
            second: { b: "2", a: "1" },
            first: "ok",
            skipped: undefined,
          },
          "x-meta": { first: "ok", second: { a: "1", b: "2" } },
        },
      },
    });

    const canonicalKey = http.requests.read.queryKey({
      input: {
        headers: {
          "x-meta": { first: "ok", second: { a: "1", b: "2" } },
        },
      },
    });

    expect(reorderedKey).toStrictEqual(canonicalKey);
    expect(reorderedKey.at(-1)).toStrictEqual({
      headers: {
        "x-meta": { first: "ok", second: { a: "1", b: "2" } },
      },
    });

    expect(() =>
      http.requests.read.queryOptions({
        input: {
          headers: {
            "X-Meta": { second: { b: "2", a: "1" }, first: "ok" },
            "x-meta": { first: "ok", second: { a: "1", b: "3" } },
          },
        },
      })
    ).toThrow(expect.objectContaining({ code: "RequestEncodingFailed" }));

    const sparse: string[] = [];
    sparse[1] = "a";
    expect(() =>
      http.requests.read.queryOptions({
        input: {
          headers: {
            "X-Meta": sparse,
            "x-meta": sparse,
          },
        },
      })
    ).toThrow(expect.objectContaining({ code: "InvalidKeyValue" }));

    expect(() =>
      http.requests.read.queryOptions({
        input: {
          headers: {
            "X-Meta": { constructor: "bad" },
            "x-meta": { constructor: "bad" },
          },
        },
      })
    ).toThrow(expect.objectContaining({ code: "InvalidKeyValue" }));
  });

  it("omits nested undefined query members while preserving shared caller values", () => {
    const contract = HttpApi.make("nested").add(
      HttpApiGroup.make("requests").add(
        HttpApiEndpoint.get("read", "/read", {
          query: {
            rows: Schema.Array(
              Schema.Struct({
                id: Schema.String,
                absent: Schema.optional(Schema.String),
              })
            ),
          },
        })
      )
    );

    const http = createHttpApiQueryUtils(contract, {
      client: Effect.runSync(makeUnusedHttpClient(contract)),
      keyPrefix: ["test"],
    });

    const shared = { id: "first" };

    const input = {
      query: { rows: [shared, { id: "second", absent: undefined }, shared] },
    };

    const key = http.requests.read.queryKey({ input });

    expect(key.at(-1)).toStrictEqual({
      query: { rows: [{ id: "first" }, { id: "second" }, { id: "first" }] },
    });
    expect(input.query.rows[0]).toBe(shared);
    expect({
      row: input.query.rows[1],
      rowsFrozen: Object.isFrozen(input.query.rows),
    }).toStrictEqual({
      row: { id: "second", absent: undefined },
      rowsFrozen: false,
    });
    expect(input.query.rows[2]).toBe(shared);
    shared.id = "changed";
    expect(key.at(-1)).toStrictEqual({
      query: { rows: [{ id: "first" }, { id: "second" }, { id: "first" }] },
    });
  });

  it("preserves array order and rejects missing array entries in default request keys", () => {
    const contract = HttpApi.make("arrays").add(
      HttpApiGroup.make("search").add(
        HttpApiEndpoint.get("find", "/find", {
          query: { values: Schema.Array(Schema.String) },
        })
      )
    );

    const http = createHttpApiQueryUtils(contract, {
      client: Effect.runSync(makeUnusedHttpClient(contract)),
      keyPrefix: ["test"],
    });

    expect(
      http.search.find
        .queryKey({ input: { query: { values: ["b", "a"] } } })
        .at(-1)
    ).toStrictEqual({
      query: { values: ["b", "a"] },
    });
    expect(
      http.search.find.queryKey({ input: { query: { values: ["b", "a"] } } })
    ).not.toStrictEqual(
      http.search.find.queryKey({ input: { query: { values: ["a", "b"] } } })
    );

    /* oxlint-disable unicorn/no-new-array */
    for (const values of [new Array<unknown>(1), [undefined]]) {
      expect(() =>
        // @ts-expect-error Runtime key validation rejects sparse and undefined array values.
        http.search.find.queryOptions({ input: { query: { values } } })
      ).toThrow(
        expect.objectContaining({ _tag: "EffectHttpApiQueryKeyError" })
      );
    }
    /* oxlint-enable unicorn/no-new-array */
  });

  it("keeps custom encoder output strict, copied, and deeply frozen", () => {
    const input = { query: {}, headers: {}, payload: null };
    const value = { nested: { values: [2, 1] } };
    const key = encodeTestKey(() => value).requests.save.queryKey({ input });
    value.nested.values.push(3);
    expect(key.at(-1)).toStrictEqual({ nested: { values: [2, 1] } });
    const encoded = key.at(-1);

    if (
      !Predicate.isObject(encoded) ||
      !Predicate.isObject(encoded["nested"])
    ) {
      throw new TypeError("Expected a nested canonical key value");
    }

    expect(Object.isFrozen(encoded["nested"]["values"])).toBe(true);

    for (const invalid of [
      { absent: undefined },
      [undefined],
      new Uint8Array([1]),
    ]) {
      expect(() =>
        // @ts-expect-error Runtime key validation rejects non-JSON encoder output.
        encodeTestKey(() => invalid).requests.save.queryOptions({
          input,
        })
      ).toThrow(expect.objectContaining({ code: "InvalidKeyValue" }));
    }
  });

  it("ignores an undefined key encoder for a group or an unknown endpoint", () => {
    const contract = HttpApi.make("maps").add(
      HttpApiGroup.make("users").add(
        HttpApiEndpoint.get("get", "/users/:id", {
          params: { id: Schema.String },
        })
      )
    );

    const client = Effect.runSync(makeUnusedHttpClient(contract));
    expect(() =>
      createHttpApiQueryUtils(contract, {
        client,
        keyPrefix: ["test"],
        // @ts-expect-error Runtime validation treats undefined encoders as absent.
        keyEncoders: { users: { unknownEndpoint: undefined } },
      })
    ).not.toThrow();
    expect(() =>
      createHttpApiQueryUtils(contract, {
        client,
        keyPrefix: ["test"],
        // @ts-expect-error Only code without exactOptionalPropertyTypes can pass undefined.
        keyEncoders: { users: undefined },
      })
    ).not.toThrow();
    expect(() =>
      createHttpApiQueryUtils(contract, {
        client,
        keyPrefix: ["test"],
        // @ts-expect-error Runtime validation rejects encoders for unknown endpoints.
        keyEncoders: { users: { unknownEndpoint: () => null } },
      })
    ).toThrow(expect.objectContaining({ code: "UnknownKeyEncoder" }));
  });

  it("validates the declaration-based encoder map atomically, including empty unknown groups", () => {
    const contract = HttpApi.make("maps").add(
      HttpApiGroup.make("forms.v1", { topLevel: true }).add(
        HttpApiEndpoint.post("save.one", "/save", {
          payload: [Schema.String, Schema.Finite],
        }),
        HttpApiEndpoint.get("ping", "/ping"),
        HttpApiEndpoint.post("upload", "/upload", {
          payload: Schema.Struct({ file: Schema.String }).pipe(
            HttpApiSchema.asMultipart()
          ),
        })
      )
    );

    let encoded = false;

    const encode = () => {
      encoded = true;

      return null;
    };

    for (const keyEncoders of [
      { unknown: {} },
      { "forms.v1.save.one": encode },
      { "forms.v1": { unknown: encode } },
      { "forms.v1": { ping: encode } },
      { "forms.v1": { upload: encode } },
    ]) {
      expect(() =>
        createHttpApiQueryUtils(contract, {
          client: Effect.runSync(makeUnusedHttpClient(contract)),
          keyPrefix: ["test"],
          // @ts-expect-error Runtime validation rejects encoders for unknown or unsupported endpoints.
          keyEncoders,
        })
      ).toThrow(expect.objectContaining({ code: "UnknownKeyEncoder" }));
    }

    expect(() =>
      createHttpApiQueryUtils(contract, {
        client: Effect.runSync(makeUnusedHttpClient(contract)),
        keyPrefix: ["test"],
        // @ts-expect-error Runtime validation rejects encoders for inputless endpoints.
        keyEncoders: { "forms.v1": { ping: encode } },
      })
    ).toThrow(
      expect.objectContaining({
        code: "UnknownKeyEncoder",
        apiId: "maps",
        groupId: "forms.v1",
        endpoint: "ping",
      })
    );
    expect(encoded).toBe(false);

    const custom = createHttpApiQueryUtils(contract, {
      client: Effect.runSync(makeUnusedHttpClient(contract)),
      keyPrefix: ["test"],
      keyEncoders: {
        "forms.v1": {
          "save.one": ({ payload }) => ({
            kind: Predicate.isNumber(payload) ? "number" : "string",
            value: payload,
          }),
        },
      },
    });

    expect(
      custom["save.one"].queryKey({ input: { payload: 1 } }).at(-1)
    ).toStrictEqual({
      kind: "number",
      value: 1,
    });
  });

  it("requires an encoder for Redacted values and opaque encoding middleware in every request part", () => {
    class Encoding extends Context.Service<Encoding, Record<string, never>>()(
      "HttpKeys/Encoding"
    ) {}

    const plain = Schema.Struct({ value: Schema.String });

    const schemas = [
      Schema.Struct({ value: Schema.Redacted(Schema.String) }),
      plain.pipe(
        Schema.middlewareEncoding<typeof plain, Encoding>((encoding) =>
          Encoding.pipe(Effect.flatMap(() => encoding))
        )
      ),
      plain.pipe(Schema.middlewareEncoding((encoding) => encoding)),
    ];

    for (const part of ["params", "query", "headers", "payload"] as const) {
      for (const schema of schemas) {
        const contract = HttpApi.make("unsafe").add(
          HttpApiGroup.make("requests").add(
            HttpApiEndpoint.post("save", "/:value", { [part]: schema })
          )
        );

        expect(() =>
          createHttpApiQueryUtils(contract, {
            client: Effect.runSync(makeUnusedHttpClient(contract)),
            keyPrefix: ["test"],
          })
        ).toThrow(expect.objectContaining({ code: "MissingKeyEncoder" }));
        let received: unknown;

        /* oxlint-disable anti-slop/no-unknown-parameters */
        const safe = createHttpApiQueryUtils(contract, {
          client: Effect.runSync(makeUnusedHttpClient(contract)),
          keyPrefix: ["test"],
          // @ts-expect-error The computed request part erases the endpoint input type.
          keyEncoders: {
            requests: {
              save: (request: unknown) => {
                received = request;

                return { identity: "public-id" };
              },
            },
          },
        });

        /* oxlint-enable anti-slop/no-unknown-parameters */
        const input = { [part]: { value: Redacted.make("secret") } };
        // @ts-expect-error The computed request part erases the endpoint input type.
        expect(safe.requests.save.queryKey({ input }).at(-1)).toStrictEqual({
          identity: "public-id",
        });
        expect(received).toBe(input);
      }
    }
  });

  it("requires custom key encoders for fields annotated with HttpApi.RedactedNames across API, group, and endpoint levels", async () => {
    const apiHeaderOnly = HttpApi.make("api-header-only")
      .annotate(HttpApi.RedactedNames, { headers: ["x-api-token"] })
      .add(
        HttpApiGroup.make("g").add(
          HttpApiEndpoint.get("read", "/read", {
            headers: { "X-Api-Token": Schema.String },
          })
        )
      );

    const groupQueryOnly = HttpApi.make("group-query-only").add(
      HttpApiGroup.make("g")
        .annotate(HttpApi.RedactedNames, { query: ["buildargs"] })
        .add(
          HttpApiEndpoint.get("read", "/read", {
            query: {
              buildargs: Schema.Struct({ NPM_TOKEN: Schema.String }),
            },
          })
        )
    );

    const endpointRegexOnly = HttpApi.make("endpoint-regex-only").add(
      HttpApiGroup.make("g").add(
        HttpApiEndpoint.get("read", "/read", {
          query: { nested: Schema.Struct({ secret_key: Schema.String }) },
        }).annotate(HttpApi.RedactedNames, { query: [/secret/iu] })
      )
    );

    const combinedLayers = HttpApi.make("combined-layers")
      .annotate(HttpApi.RedactedNames, { headers: ["x-api-token"] })
      .add(
        HttpApiGroup.make("g")
          .annotate(HttpApi.RedactedNames, { query: ["other"] })
          .add(
            HttpApiEndpoint.get("read", "/read", {
              headers: { "x-api-token": Schema.String },
            })
          )
      );

    const getPayloadRedacted = HttpApi.make("get-payload-redacted")
      .annotate(HttpApi.RedactedNames, { query: ["token"] })
      .add(
        HttpApiGroup.make("g").add(
          HttpApiEndpoint.get("read", "/read", {
            payload: { token: Schema.String },
          })
        )
      );

    const openRecordRedacted = HttpApi.make("open-record-redacted")
      .annotate(HttpApi.RedactedNames, { headers: ["x-api-token"] })
      .add(
        HttpApiGroup.make("g").add(
          HttpApiEndpoint.get("read", "/read", {
            headers: Schema.Record(Schema.String, Schema.String),
          })
        )
      );

    const paramsRedacted = HttpApi.make("params-redacted")
      .annotate(HttpApi.RedactedNames, { params: ["token"] })
      .add(
        HttpApiGroup.make("g").add(
          HttpApiEndpoint.get("read", "/invites/:token", {
            params: { token: Schema.String },
          }).annotate(HttpApi.RedactedNames, { headers: ["x-other"] })
        )
      );

    const positionalParamsRedacted = HttpApi.make("tuple-params-redacted").add(
      HttpApiGroup.make("g").add(
        HttpApiEndpoint.get("read", "/invites/:0", {
          params: Schema.Tuple([Schema.String]),
        }).annotate(HttpApi.RedactedNames, { params: ["0"] })
      )
    );

    const openParamsRedacted = (
      [
        ["/x/:café", "café"],
        ["/x/:a:b", "a:b"],
        ["/x/:id?", "id"],
        ["/x/*", "*"],
      ] as const
    ).map(([path, name]) =>
      HttpApi.make("open-params-redacted").add(
        HttpApiGroup.make("g").add(
          HttpApiEndpoint.get("read", path, {
            params: Schema.Record(Schema.String, Schema.String),
          }).annotate(HttpApi.RedactedNames, { params: [name] })
        )
      )
    );

    const otherParamsRedacted = HttpApi.make("other-params-redacted").add(
      HttpApiGroup.make("g").add(
        HttpApiEndpoint.get("read", "/invites::token/:tokenId/:Token:archive", {
          params: { tokenId: Schema.String, Token: Schema.String },
        }).annotate(HttpApi.RedactedNames, { params: ["token", "archive"] }),
        HttpApiEndpoint.get("open", "/open::token/:id", {
          params: Schema.Record(Schema.String, Schema.String),
        }).annotate(HttpApi.RedactedNames, { params: ["token"] })
      )
    );

    expectMissingEncoder(() => {
      createHttpApiQueryUtils(paramsRedacted, {
        client: Effect.runSync(makeUnusedHttpClient(paramsRedacted)),
        keyPrefix: ["test"],
      });
    });
    expectMissingEncoder(() => {
      createHttpApiQueryUtils(positionalParamsRedacted, {
        client: Effect.runSync(makeUnusedHttpClient(positionalParamsRedacted)),
        keyPrefix: ["test"],
      });
    });

    for (const openApi of openParamsRedacted) {
      expectMissingEncoder(() => {
        createHttpApiQueryUtils(openApi, {
          client: Effect.runSync(makeUnusedHttpClient(openApi)),
          keyPrefix: ["test"],
        });
      });
    }

    expect(() => {
      createHttpApiQueryUtils(otherParamsRedacted, {
        client: Effect.runSync(makeUnusedHttpClient(otherParamsRedacted)),
        keyPrefix: ["test"],
      });
    }).not.toThrow();
    expectMissingEncoder(() => {
      createHttpApiQueryUtils(apiHeaderOnly, {
        client: Effect.runSync(makeUnusedHttpClient(apiHeaderOnly)),
        keyPrefix: ["test"],
      });
    });
    expectMissingEncoder(() => {
      createHttpApiQueryUtils(groupQueryOnly, {
        client: Effect.runSync(makeUnusedHttpClient(groupQueryOnly)),
        keyPrefix: ["test"],
      });
    });
    expectMissingEncoder(() => {
      createHttpApiQueryUtils(endpointRegexOnly, {
        client: Effect.runSync(makeUnusedHttpClient(endpointRegexOnly)),
        keyPrefix: ["test"],
      });
    });
    expectMissingEncoder(() => {
      createHttpApiQueryUtils(combinedLayers, {
        client: Effect.runSync(makeUnusedHttpClient(combinedLayers)),
        keyPrefix: ["test"],
      });
    });
    expectMissingEncoder(() => {
      createHttpApiQueryUtils(getPayloadRedacted, {
        client: Effect.runSync(makeUnusedHttpClient(getPayloadRedacted)),
        keyPrefix: ["test"],
      });
    });
    expectMissingEncoder(() => {
      createHttpApiQueryUtils(openRecordRedacted, {
        client: Effect.runSync(makeUnusedHttpClient(openRecordRedacted)),
        keyPrefix: ["test"],
      });
    });

    const apiContract = HttpApi.make("redacted-names")
      .annotate(HttpApi.RedactedNames, {
        headers: ["x-api-token"],
        query: ["token"],
      })
      .add(
        HttpApiGroup.make("scoped")
          .annotate(HttpApi.RedactedNames, {
            headers: [/^x-group-secret-/iu],
            query: ["buildargs"],
          })
          .add(
            HttpApiEndpoint.get("publicList", "/public", {
              query: { page: Schema.FiniteFromString },
              success: Schema.String,
            }),
            HttpApiEndpoint.get("apiHeader", "/api-header", {
              headers: { "x-api-token": Schema.String, locale: Schema.String },
              success: Schema.String,
            }),
            HttpApiEndpoint.get("groupQuery", "/group-query", {
              query: { token: Schema.String, tag: Schema.String },
              success: Schema.String,
            }),
            HttpApiEndpoint.get("endpointQuery", "/endpoint-query", {
              query: { secret_key: Schema.String },
              success: Schema.String,
            }).annotate(HttpApi.RedactedNames, { query: [/secret/iu] }),
            HttpApiEndpoint.get("getPayload", "/get-payload", {
              payload: { token: Schema.String, label: Schema.String },
              success: Schema.String,
            }),
            HttpApiEndpoint.get("dynamicHeaders", "/dynamic-headers", {
              headers: Schema.Record(Schema.String, Schema.String),
              success: Schema.String,
            })
          )
      );

    let receivedHeaderSecret: string | undefined;
    let receivedQuerySecret: string | undefined;

    const handlers = HttpApiBuilder.group(apiContract, "scoped", (group) =>
      group
        .handle("publicList", ({ query }) =>
          Effect.succeed(`page:${query.page}`)
        )
        .handle("apiHeader", ({ headers }) => {
          receivedHeaderSecret = headers["x-api-token"];

          return Effect.succeed(`${headers.locale}:ok`);
        })
        .handle("groupQuery", ({ query }) => {
          receivedQuerySecret = query.token;

          return Effect.succeed(`${query.tag}:ok`);
        })
        .handle("endpointQuery", ({ query }) =>
          Effect.succeed(query.secret_key)
        )
        .handle("getPayload", ({ payload }) =>
          Effect.succeed(`${payload.label}:${payload.token}`)
        )
        .handle("dynamicHeaders", ({ headers }) =>
          Effect.succeed(headers["x-group-secret-key"] ?? "none")
        )
    );

    const scope = Scope.makeUnsafe();

    const client = await Effect.runPromise(
      HttpApiTest.groups(apiContract, ["scoped"]).pipe(
        Effect.provide(Layer.mergeAll(handlers, HttpServer.layerServices)),
        Effect.provideService(Scope.Scope, scope)
      )
    );

    let receivedTransportSecret: string | undefined;

    const transportApi = HttpApi.make("transport-auth")
      .annotate(HttpApi.RedactedNames, { headers: ["x-api-token"] })
      .add(
        HttpApiGroup.make("scoped").add(
          HttpApiEndpoint.get("publicList", "/public", {
            query: { page: Schema.FiniteFromString },
            success: Schema.String,
          })
        )
      );

    const transportClient = await Effect.runPromise(
      HttpApiClient.makeWith(transportApi, {
        baseUrl: "https://example.test",
        httpClient: HttpClient.make((request) =>
          Effect.sync(() => {
            receivedTransportSecret = request.headers["x-api-token"];

            return HttpClientResponse.fromWeb(request, Response.json("page:2"));
          })
        ).pipe(
          HttpClient.mapRequest((request) =>
            HttpClientRequest.setHeader(
              request,
              "x-api-token",
              "transport-injected-secret"
            )
          )
        ),
      })
    );

    const transportHttp = createHttpApiQueryUtils(transportApi, {
      client: transportClient,
      keyPrefix: ["transport"],
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } },
    });

    try {
      const http = createHttpApiQueryUtils(apiContract, {
        client,
        keyPrefix: ["redacted"],
        keyEncoders: {
          scoped: {
            apiHeader: ({ headers }) => ({ locale: headers.locale }),
            groupQuery: ({ query }) => ({ tag: query.tag }),
            endpointQuery: () => ({ scope: "redacted" }),
            getPayload: ({ payload }) => ({ label: payload.label }),
            dynamicHeaders: () => ({ scope: "dynamic" }),
          },
        },
      });

      const publicResult = await queryClient.query(
        http.scoped.publicList.queryOptions({ input: { query: { page: 2 } } })
      );

      await queryClient.query(
        transportHttp.scoped.publicList.queryOptions({
          input: { query: { page: 2 } },
        })
      );

      const headerResult = await queryClient.query(
        http.scoped.apiHeader.queryOptions({
          input: {
            headers: { "x-api-token": "super-secret-header", locale: "en" },
          },
        })
      );

      const queryResult = await queryClient.query(
        http.scoped.groupQuery.queryOptions({
          input: {
            query: { token: "super-secret-query", tag: "v1" },
          },
        })
      );

      const snapshotJson = JSON.stringify(dehydrate(queryClient));
      expect({
        publicResult,
        headerResult,
        queryResult,
        receivedHeaderSecret,
        receivedQuerySecret,
        receivedTransportSecret,
        leakedHeader: snapshotJson.includes("super-secret-header"),
        leakedQuery: snapshotJson.includes("super-secret-query"),
        leakedTransport: snapshotJson.includes("transport-injected-secret"),
      }).toStrictEqual({
        publicResult: "page:2",
        headerResult: "en:ok",
        queryResult: "v1:ok",
        receivedHeaderSecret: "super-secret-header",
        receivedQuerySecret: "super-secret-query",
        receivedTransportSecret: "transport-injected-secret",
        leakedHeader: false,
        leakedQuery: false,
        leakedTransport: false,
      });
    } finally {
      queryClient.clear();
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }
  });

  it("keeps declared secret names of every request part out of default keys", () => {
    interface Tree {
      readonly child?: Tree;
    }

    const recursive = Schema.Struct({
      child: Schema.suspend((): Schema.Codec<Tree> => recursive),
    });

    const renamed = Schema.Struct({ id: Schema.String }).pipe(
      Schema.encodeKeys({ id: "token" })
    );

    for (const part of ["params", "query", "headers", "payload"]) {
      for (const schema of [Schema.Struct({ token: Schema.String }), renamed]) {
        expectMissingEncoder(() => {
          buildSecretRead(part, schema);
        });
      }

      const read = buildSecretRead(part, Schema.Struct({ id: Schema.String }));
      const input = { [part]: { id: "1", token: "private" } };
      // @ts-expect-error The computed request part erases the endpoint input type.
      expect(read.queryKey({ input }).at(-1)).toStrictEqual({
        [part]: { id: "1" },
      });
    }

    for (const schema of [
      recursive,
      Schema.Struct({}),
      Schema.Struct({ nested: Schema.Struct({}) }),
      Schema.StructWithRest(Schema.Struct({ id: Schema.String }), [
        Schema.Record(Schema.String, Schema.String),
      ]),
      Schema.Union([
        Schema.Struct({ id: Schema.String }),
        Schema.Struct({ token: Schema.String }),
      ]),
      Schema.Struct({ nested: Schema.Unknown }),
      Schema.Struct({ nested: Schema.Any }),
      Schema.Struct({ nested: Schema.ObjectKeyword }),
      Schema.suspend(() => Schema.Struct({ token: Schema.String })),
    ]) {
      expectMissingEncoder(() => {
        buildSecretRead("query", schema);
      });
    }

    const lazy = Schema.suspend(() => Schema.Struct({ by: Schema.String }));

    expect(() =>
      buildSecretRead("query", Schema.Struct({ first: lazy, second: lazy }))
    ).not.toThrow();

    const bodyContract = HttpApi.make("secret-body")
      .annotate(HttpApi.RedactedNames, { query: ["token"] })
      .add(
        HttpApiGroup.make("requests").add(
          HttpApiEndpoint.post("save", "/save", {
            payload: Schema.Struct({ token: Schema.String }),
          })
        )
      );

    expect(() =>
      createHttpApiQueryUtils(bodyContract, {
        client: Effect.runSync(makeUnusedHttpClient(bodyContract)),
      })
    ).not.toThrow();

    expectMissingEncoder(() => {
      buildSecretRead("headers", Schema.Struct({}));
    });

    const read = buildSecretRead(
      "params",
      Schema.Struct({ Token: Schema.String })
    );

    const input = { params: { Token: "public" } };
    // @ts-expect-error The computed request part erases the endpoint input type.
    expect(read.queryKey({ input }).at(-1)).toStrictEqual(input);
  });

  it("rejects case-sensitive header regexes, tuple-array queries, USVString-normalized names, encoded keys, addHttpApi, and streaming endpoints", () => {
    const caseSensitiveHeader = HttpApi.make("case-sensitive-header")
      .annotate(HttpApi.RedactedNames, { headers: [/^x-token$/u] })
      .add(
        HttpApiGroup.make("g").add(
          HttpApiEndpoint.get("read", "/read", {
            headers: { "X-Token": Schema.String },
          })
        )
      );

    const tupleArrayQuery = HttpApi.make("tuple-array-query")
      .annotate(HttpApi.RedactedNames, { query: ["token"] })
      .add(
        HttpApiGroup.make("g").add(
          HttpApiEndpoint.get("read", "/read", {
            query: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
          })
        )
      );

    const loneSurrogateQuery = HttpApi.make("lone-surrogate-query")
      .annotate(HttpApi.RedactedNames, { query: ["\uFFFD"] })
      .add(
        HttpApiGroup.make("g").add(
          HttpApiEndpoint.get("read", "/read", {
            query: { "\uD800": Schema.String },
          })
        )
      );

    const suspendedRenamed = Schema.suspend(() =>
      Schema.Union([
        Schema.Struct({ publicField: Schema.String }),
        Schema.Struct({ authToken: Schema.String }).pipe(
          Schema.encodeKeys({ authToken: "token" })
        ),
      ])
    );

    const encodedKeysUnion = HttpApi.make("encoded-keys-union")
      .annotate(HttpApi.RedactedNames, { query: ["token"] })
      .add(
        HttpApiGroup.make("g").add(
          HttpApiEndpoint.get("read", "/read", {
            query: suspendedRenamed,
          })
        )
      );

    const importedSubApi = HttpApi.make("imported")
      .annotate(HttpApi.RedactedNames, { headers: ["x-imported-secret"] })
      .add(
        HttpApiGroup.make("sub").add(
          HttpApiEndpoint.get("read", "/read", {
            headers: { "x-imported-secret": Schema.String },
          })
        )
      );

    const parentApi = HttpApi.make("parent").addHttpApi(importedSubApi);

    const streamingRedacted = HttpApi.make("streaming-redacted")
      .annotate(HttpApi.RedactedNames, { query: ["token"] })
      .add(
        HttpApiGroup.make("g").add(
          HttpApiEndpoint.get("watch", "/watch", {
            query: { token: Schema.String },
            success: HttpApiSchema.StreamSse({ data: Schema.String }),
          })
        )
      );

    expectMissingEncoder(() => {
      createHttpApiQueryUtils(caseSensitiveHeader, {
        client: Effect.runSync(makeUnusedHttpClient(caseSensitiveHeader)),
        keyPrefix: ["test"],
      });
    });
    expectMissingEncoder(() => {
      createHttpApiQueryUtils(tupleArrayQuery, {
        client: Effect.runSync(makeUnusedHttpClient(tupleArrayQuery)),
        keyPrefix: ["test"],
      });
    });
    expectMissingEncoder(() => {
      createHttpApiQueryUtils(loneSurrogateQuery, {
        client: Effect.runSync(makeUnusedHttpClient(loneSurrogateQuery)),
        keyPrefix: ["test"],
      });
    });
    expectMissingEncoder(() => {
      createHttpApiQueryUtils(encodedKeysUnion, {
        client: Effect.runSync(makeUnusedHttpClient(encodedKeysUnion)),
        keyPrefix: ["test"],
      });
    });
    expectMissingEncoder(() => {
      createHttpApiQueryUtils(parentApi, {
        client: Effect.runSync(makeUnusedHttpClient(parentApi)),
        keyPrefix: ["test"],
      });
    });
    expectMissingEncoder(() => {
      createHttpApiQueryUtils(streamingRedacted, {
        client: Effect.runSync(makeUnusedHttpClient(streamingRedacted)),
        keyPrefix: ["test"],
      });
    });

    const unredactedNested = HttpApi.make("unredacted-nested-query")
      .annotate(HttpApi.RedactedNames, { query: [/^filter$/u] })
      .add(
        HttpApiGroup.make("g").add(
          HttpApiEndpoint.get("read", "/read", {
            query: { filter: Schema.Struct({ id: Schema.String }) },
          })
        )
      );

    const unredactedUtils = createHttpApiQueryUtils(unredactedNested, {
      client: Effect.runSync(makeUnusedHttpClient(unredactedNested)),
      keyPrefix: ["test"],
    });

    expect(
      unredactedUtils.g.read
        .queryKey({ input: { query: { filter: { id: "1" } } } })
        .at(-1)
    ).toStrictEqual({
      query: { filter: { id: "1" } },
    });
  });

  it("preserves repeated wire-parameter ordering for colliding URL-encoded request parts", async () => {
    const wireValue = Schema.Union([
      Schema.String,
      Schema.Array(Schema.String),
      Schema.Record(
        Schema.String,
        Schema.Union([
          Schema.String,
          Schema.Array(Schema.String),
          Schema.Record(Schema.String, Schema.String),
        ])
      ),
    ]);

    const dynamicRecord = Schema.Record(Schema.String, wireValue);

    const contract = HttpApi.make("wire-order").add(
      HttpApiGroup.make("search", { topLevel: true }).add(
        HttpApiEndpoint.get("query", "/query", {
          query: dynamicRecord,
          success: Schema.String,
        }),
        HttpApiEndpoint.get("getPayload", "/get-payload", {
          payload: { filter: Schema.optional(dynamicRecord) },
          success: Schema.String,
        }),
        HttpApiEndpoint.post("formPayload", "/form-payload", {
          payload: dynamicRecord.pipe(HttpApiSchema.asFormUrlEncoded()),
          success: Schema.String,
        }),
        HttpApiEndpoint.get("fixed", "/fixed", {
          query: { first: Schema.String, second: Schema.String },
          success: Schema.String,
        }),
        HttpApiEndpoint.get("payloadAndQuery", "/payload-and-query", {
          payload: {
            tag: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
          },
          query: {
            tag: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
          },
          success: Schema.String,
        })
      )
    );

    let queryCalls = 0;

    const handlers = HttpApiBuilder.group(contract, "search", (group) =>
      group
        .handle("query", () =>
          Effect.gen(function* readRawQuery() {
            queryCalls += 1;
            const request = yield* HttpServerRequest.HttpServerRequest;

            return request.url;
          })
        )
        .handle("getPayload", () =>
          Effect.gen(function* readRawGetPayload() {
            const request = yield* HttpServerRequest.HttpServerRequest;

            return request.url;
          })
        )
        .handle("formPayload", () =>
          Effect.gen(function* readRawFormPayload() {
            const request = yield* HttpServerRequest.HttpServerRequest;

            return yield* Effect.orDie(request.text);
          })
        )
        .handle("fixed", ({ query }) =>
          Effect.succeed(`${query.first}:${query.second}`)
        )
        .handle("payloadAndQuery", () =>
          Effect.gen(function* readCombinedUrl() {
            const request = yield* HttpServerRequest.HttpServerRequest;

            return request.url;
          })
        )
    );

    const scope = Scope.makeUnsafe();

    const client = await Effect.runPromise(
      HttpApiTest.groups(contract, ["search"]).pipe(
        Effect.provide(Layer.mergeAll(handlers, HttpServer.layerServices)),
        Effect.provideService(Scope.Scope, scope)
      )
    );

    const http = createHttpApiQueryUtils(contract, {
      client,
      keyPrefix: ["wire-order"],
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } },
    });

    try {
      const literalFirst = { "a[b]": "1", a: { b: "2" } };
      const nestedFirst = { a: { b: "2" }, "a[b]": "1" };
      const surrogateFirst = { "\uD800": "A", "\uD801": "B" };
      const surrogateSecond = { "\uD801": "B", "\uD800": "A" };

      expect({
        reorderedDistinct:
          JSON.stringify(
            http.query.queryKey({ input: { query: literalFirst } })
          ) !==
          JSON.stringify(
            http.query.queryKey({ input: { query: nestedFirst } })
          ),
        surrogateDistinct:
          JSON.stringify(
            http.query.queryKey({ input: { query: surrogateFirst } })
          ) !==
          JSON.stringify(
            http.query.queryKey({ input: { query: surrogateSecond } })
          ),
        nestedDistinct:
          JSON.stringify(
            http.query.queryKey({
              input: { query: { x: { "a][b": "1", a: { b: "2" } } } },
            })
          ) !==
          JSON.stringify(
            http.query.queryKey({
              input: { query: { x: { a: { b: "2" }, "a][b": "1" } } },
            })
          ),
        arrayDistinct:
          JSON.stringify(
            http.query.queryKey({
              input: { query: { "a[b]": "1", a: { b: ["2", "3"] } } },
            })
          ) !==
          JSON.stringify(
            http.query.queryKey({
              input: { query: { a: { b: ["2", "3"] }, "a[b]": "1" } },
            })
          ),
        unrelatedKeyReused:
          JSON.stringify(
            http.query.queryKey({
              input: { query: { c: "3", "a[b]": "1", a: { b: "2" } } },
            })
          ) ===
          JSON.stringify(
            http.query.queryKey({
              input: { query: { "a[b]": "1", a: { b: "2" }, c: "3" } },
            })
          ),
      }).toStrictEqual({
        reorderedDistinct: true,
        surrogateDistinct: true,
        nestedDistinct: true,
        arrayDistinct: true,
        unrelatedKeyReused: true,
      });

      const [
        firstUrl,
        secondUrl,
        surrogateFirstUrl,
        surrogateSecondUrl,
        getPayloadFirst,
        getPayloadSecond,
        formFirst,
        formSecond,
        payloadAndQueryFirst,
        payloadAndQuerySecond,
      ] = await Promise.all([
        queryClient.query(
          http.query.queryOptions({ input: { query: literalFirst } })
        ),
        queryClient.query(
          http.query.queryOptions({ input: { query: nestedFirst } })
        ),
        queryClient.query(
          http.query.queryOptions({ input: { query: surrogateFirst } })
        ),
        queryClient.query(
          http.query.queryOptions({ input: { query: surrogateSecond } })
        ),
        queryClient.query(
          http.getPayload.queryOptions({
            input: { payload: { filter: { "b][c": "1", b: { c: "2" } } } },
          })
        ),
        queryClient.query(
          http.getPayload.queryOptions({
            input: { payload: { filter: { b: { c: "2" }, "b][c": "1" } } },
          })
        ),
        queryClient.query(
          http.formPayload.queryOptions({ input: { payload: literalFirst } })
        ),
        queryClient.query(
          http.formPayload.queryOptions({ input: { payload: nestedFirst } })
        ),
        queryClient.query(
          http.payloadAndQuery.queryOptions({
            input: { payload: { tag: "1" }, query: { tag: "2" } },
          })
        ),
        queryClient.query(
          http.payloadAndQuery.queryOptions({
            input: { payload: { tag: "2" }, query: { tag: "1" } },
          })
        ),
      ]);

      expect({
        firstUrl,
        secondUrl,
        surrogateFirstUrl,
        surrogateSecondUrl,
        queryCalls,
        getPayloadFirst,
        getPayloadSecond,
        formFirst,
        formSecond,
        payloadAndQueryFirst,
        payloadAndQuerySecond,
        fixedKey: http.fixed
          .queryKey({ input: { query: { second: "2", first: "1" } } })
          .at(-1),
      }).toStrictEqual({
        firstUrl: "/query?a%5Bb%5D=1&a%5Bb%5D=2",
        secondUrl: "/query?a%5Bb%5D=2&a%5Bb%5D=1",
        surrogateFirstUrl: "/query?%EF%BF%BD=A&%EF%BF%BD=B",
        surrogateSecondUrl: "/query?%EF%BF%BD=B&%EF%BF%BD=A",
        queryCalls: 4,
        getPayloadFirst:
          "/get-payload?filter%5Bb%5D%5Bc%5D=1&filter%5Bb%5D%5Bc%5D=2",
        getPayloadSecond:
          "/get-payload?filter%5Bb%5D%5Bc%5D=2&filter%5Bb%5D%5Bc%5D=1",
        formFirst: "a%5Bb%5D=1&a%5Bb%5D=2",
        formSecond: "a%5Bb%5D=2&a%5Bb%5D=1",
        payloadAndQueryFirst: "/payload-and-query?tag=1&tag=2",
        payloadAndQuerySecond: "/payload-and-query?tag=2&tag=1",
        fixedKey: { query: { first: "1", second: "2" } },
      });
    } finally {
      queryClient.clear();
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }
  });

  it("normalizes Headers.fromInput, custom-prototype header bags, and OptionFromOptionalKey query schemas", () => {
    const headerBagProto = {};

    const makeHeaderBag = (
      token: string,
      extra?: string,
      includeExtra = false
    ): Record<string, string | undefined> => {
      // oxlint-disable-next-line typescript/no-unsafe-assignment
      const bag: Record<string, string | undefined> =
        Object.create(headerBagProto);

      bag["X-Token"] = token;

      if (includeExtra) {
        bag["X-Extra"] = extra;
      }

      return bag;
    };

    const HeaderBagSchema = Schema.declare(
      (value): value is Record<string, string | undefined> =>
        Predicate.isObject(value) &&
        Object.getPrototypeOf(value) === headerBagProto
    );

    const regressionApi = HttpApi.make("header-and-optional-key").add(
      HttpApiGroup.make("items", { topLevel: true })
        .add(
          HttpApiEndpoint.get("effectHeaders", "/effect-headers", {
            headers: Schema.declare(Headers.isHeaders),
            disableCodecs: true,
            success: Schema.String,
          })
        )
        .add(
          HttpApiEndpoint.get("classHeaders", "/class-headers", {
            headers: HeaderBagSchema,
            disableCodecs: true,
            success: Schema.String,
          })
        )
        .add(
          HttpApiEndpoint.get("optionalQuery", "/optional-query", {
            query: Schema.OptionFromOptionalKey(
              Schema.Struct({ page: Schema.Int })
            ),
            success: Schema.String,
          })
        )
    );

    const regressionUtils = createHttpApiQueryUtils(regressionApi, {
      client: Effect.runSync(makeUnusedHttpClient(regressionApi)),
      keyPrefix: ["regression"],
    });

    // oxlint-disable-next-line typescript/no-unsafe-assignment
    const inheritedQueryInput: {
      readonly query: Option.Option<{ readonly page: number }>;
    } = Object.create({ query: Option.some({ page: 2 }) });

    expect({
      effectHeaders: regressionUtils.effectHeaders
        .queryKey({
          input: { headers: Headers.fromInput({ "X-Token": "public" }) },
        })
        .at(-1),
      classHeaders: regressionUtils.classHeaders
        .queryKey({
          input: { headers: makeHeaderBag("public", undefined, true) },
        })
        .at(-1),
      optionalNone: regressionUtils.optionalQuery
        .queryKey({
          input: { query: Option.none() },
        })
        .at(-1),
      optionalSome: regressionUtils.optionalQuery
        .queryKey({
          input: { query: Option.some({ page: 2 }) },
        })
        .at(-1),
      inheritedQuery: regressionUtils.optionalQuery.queryKey({
        input: inheritedQueryInput,
      }),
    }).toStrictEqual({
      effectHeaders: { headers: { "x-token": "public" } },
      classHeaders: { headers: { "x-token": "public" } },
      optionalNone: {},
      optionalSome: { query: { page: "2" } },
      inheritedQuery: regressionUtils.optionalQuery.queryKey({
        input: { query: Option.some({ page: 2 }) },
      }),
    });
  });
});
