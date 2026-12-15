import { describe, expect, it } from "@effect/vitest";
import { dehydrate, hashKey, hydrate, QueryClient } from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import {
  createContractHydrationRegistry,
  createRpcQueryUtils,
  EffectRpcQueryKeyError,
} from "#effect-api-query";
import type { EffectRpcQueryConfigError, JsonValue } from "#effect-api-query";
import { createQueryFilter, viewPrefix } from "#effect-api-query/advanced";

import { captureThrown } from "../fixtures/async";
import {
  GetUser,
  group,
  makeClient,
  makeRpcTestClient,
  makeUnusedRpcClient,
} from "../fixtures/effect-rpc";

const ReadJson = Rpc.make("json.read", { payload: { value: Schema.Json } });
const jsonGroup = RpcGroup.make(ReadJson);

const layoutGroup = RpcGroup.make(
  ReadJson,
  Rpc.make("json.events.watch", {
    payload: { value: Schema.Json },
    success: Schema.Int,
    stream: true,
  }),
  Rpc.make("ping", { success: Schema.Void })
);

const keyUtils = createRpcQueryUtils(group, {
  client: makeUnusedRpcClient(group),
  keyPrefix: ["properties"],
});

const jsonUtils = createRpcQueryUtils(jsonGroup, {
  client: makeUnusedRpcClient(jsonGroup),
  keyPrefix: ["properties"],
});

const forbiddenKeys: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
]);

const hasForbiddenKey = (value: JsonValue): boolean =>
  Array.isArray(value)
    ? value.some(hasForbiddenKey)
    : Predicate.isObject(value) &&
      Object.entries(value).some(
        ([key, item]) => forbiddenKeys.has(key) || hasForbiddenKey(item)
      );

const reverseKeys = (value: JsonValue): JsonValue => {
  if (Array.isArray(value)) {
    return value.map(reverseKeys);
  }

  if (Predicate.isObject(value)) {
    const entries: (readonly [string, JsonValue])[] = [];

    for (const [key, item] of Object.entries(value)) {
      entries.unshift([key, reverseKeys(item)]);
    }

    return Object.fromEntries(entries);
  }

  return value;
};

const isCanonical = (value: JsonValue): boolean => {
  if (Array.isArray(value)) {
    return Object.isFrozen(value) && value.every(isCanonical);
  }

  if (Predicate.isObject(value)) {
    const keys = Object.keys(value);

    return (
      Object.isFrozen(value) &&
      keys.every(
        (key, index) => index === 0 || (keys[index - 1] ?? "") < key
      ) &&
      Object.values(value).every(isCanonical)
    );
  }

  return !Object.is(value, -0);
};

const isJson = Schema.is(Schema.Json);

const hashes = (...keys: readonly (readonly unknown[])[]) =>
  new Set(keys.map((key) => hashKey(key)));

const readJsonKey = (value: JsonValue) =>
  jsonUtils.json.read.queryKey({ input: { value } });

const jsonRoundTrip = (value: JsonValue) =>
  Schema.decodeSync(Schema.fromJsonString(Schema.Json))(JSON.stringify(value));

describe("createRpcQueryUtils semantic key properties", () => {
  it.prop(
    "places namespace, path, terminator, view, input and policy slots identically across keys, filters, view prefixes and hydration",
    { prefix: Schema.NonEmptyArray(Schema.Json), value: Schema.Json },
    ({ prefix, value }) => {
      if (hasForbiddenKey(prefix) || hasForbiddenKey(value)) {
        return;
      }

      const utils = createRpcQueryUtils(layoutGroup, {
        client: makeUnusedRpcClient(layoutGroup),
        keyPrefix: prefix,
      });

      const registry = createContractHydrationRegistry(layoutGroup, {
        keyPrefix: prefix,
      });

      const input = { value };
      const [namespace] = utils.key();
      const root = [namespace, "rpc"];
      const read = [...root, "json", "read", null];
      const watch = [...root, "json", "events", "watch", null];
      const slot = { value: jsonRoundTrip(value) };

      const streamed = utils.json.events.watch.streamedKey({
        input,
        maxChunks: 3,
      });

      const entries = {
        query: utils.json.read.queryKey({ input }),
        infinite: utils.json.read.infiniteKey({ input }),
        live: utils.json.events.watch.liveKey({ input }),
        streamed,
        ping: utils.ping.queryKey(),
      };

      expect({
        branch: utils.json.key(),
        nested: utils.json.events.key(),
        leaf: utils.json.read.key(),
        entries: { ...entries, streamed: streamed.slice(0, -1) },
        streamedLength: streamed.length,
        mutation: utils.json.read.mutationKey(),
        viewPrefix: viewPrefix(utils.json.read, "query"),
        viewFilter: utils.json.read.queryFilter({ view: "query" }).queryKey,
        inputFilter: utils.json.read.queryFilter({ view: "query", input })
          .queryKey,
        projected: createQueryFilter(
          utils.json.read,
          "query",
          (projectedValue: JsonValue) => ({ value: projectedValue })
        )(value).queryKey,
      }).toStrictEqual({
        branch: [...root, "json"],
        nested: [...root, "json", "events"],
        leaf: read,
        entries: {
          query: [...read, "query", slot],
          infinite: [...read, "infinite", slot],
          live: [...watch, "live", slot],
          streamed: [...watch, "streamed", slot],
          ping: [...root, "ping", null, "query"],
        },
        streamedLength: watch.length + 3,
        mutation: [...read, "mutation"],
        viewPrefix: [...read, "query"],
        viewFilter: [...read, "query"],
        inputFilter: [...read, "query", slot],
        projected: [...read, "query", slot],
      });

      const queryClient = new QueryClient();
      const extra = [...entries.query, "extra"];

      for (const key of [...Object.values(entries), extra]) {
        queryClient.setQueryData(key, []);
      }

      const found = (filter: Parameters<QueryClient["isFetching"]>[0]) =>
        new Set(
          queryClient
            .getQueryCache()
            .findAll(filter)
            .map(({ queryHash }) => queryHash)
        );

      expect({
        hydrated: Object.entries(entries)
          .filter(([, key]) => registry.matches(key))
          .map(([view]) => view),
        extraHydrated: registry.matches(extra),
        tree: found(utils.queryFilter()),
        queryView: found(utils.queryFilter({ view: "query" })),
        liveBranch: found(utils.json.queryFilter({ view: "live" })),
        streamedLeaf: found(
          utils.json.events.watch.queryFilter({
            view: "streamed",
            input,
            maxChunks: 3,
          })
        ),
      }).toStrictEqual({
        hydrated: ["query", "live", "streamed", "ping"],
        extraHydrated: false,
        tree: hashes(...Object.values(entries), extra),
        queryView: hashes(entries.query, entries.ping),
        liveBranch: hashes(entries.live),
        streamedLeaf: hashes(streamed),
      });
    }
  );

  it.prop(
    "gives payloads the same query key exactly when their normalized values are equal",
    {
      left: GetUser.payloadSchema,
      other: GetUser.payloadSchema,
      relation: Schema.Literals(["copy", "toggleDefault", "reorder", "other"]),
    },
    ({ left, other, relation }) => {
      type Payload = typeof left;

      const toggleDefault = ({ id, locale }: Payload): Payload =>
        locale === undefined ? { id, locale: "en" } : { id };

      const reorder = ({ id, locale }: Payload): Payload =>
        locale === undefined ? { id } : { locale, id };

      const right = {
        copy: { ...left },
        toggleDefault: toggleDefault(left),
        reorder: reorder(left),
        other,
      }[relation];

      const key = (input: Payload) =>
        hashKey(keyUtils.users.get.queryKey({ input }));

      const normalized = { id: left.id, locale: left.locale ?? "en" };

      const equal =
        left.id === right.id &&
        (left.locale ?? "en") === (right.locale ?? "en");

      expect({
        normalized: key(normalized) === key(left),
        other: key(left) === key(right),
      }).toStrictEqual({ normalized: true, other: equal });
    }
  );

  it.prop(
    "copies JSON payloads into sorted, frozen keys independent of field order",
    { value: Schema.Json },
    ({ value }) => {
      if (hasForbiddenKey(value)) {
        expect(
          captureThrown(EffectRpcQueryKeyError, () => readJsonKey(value))
        ).toMatchObject({
          code: "InvalidKeyValue",
        });

        return;
      }

      const key = readJsonKey(value);
      const payload = key.at(-1);

      if (!isJson(payload)) {
        throw new TypeError("Expected a JSON key payload");
      }

      expect({
        canonical: isCanonical(payload),
        reordered: JSON.stringify(readJsonKey(reverseKeys(value))),
        content: jsonRoundTrip(payload),
      }).toStrictEqual({
        canonical: true,
        reordered: JSON.stringify(key),
        content: jsonRoundTrip({ value }),
      });
    }
  );

  it.prop(
    "accepts every strict JSON key prefix and encodes it canonically in the root key",
    { prefix: Schema.NonEmptyArray(Schema.Json) },
    ({ prefix }) => {
      const root = (keyPrefix: typeof prefix) =>
        createRpcQueryUtils(jsonGroup, {
          client: makeUnusedRpcClient(jsonGroup),
          keyPrefix,
        }).key();

      if (hasForbiddenKey(prefix)) {
        expect(() => root(prefix)).toThrow(
          expect.objectContaining<Partial<EffectRpcQueryConfigError>>({
            code: "InvalidKeyPrefix",
          })
        );

        return;
      }

      const [namespace] = root(prefix);
      const [first, ...rest] = prefix;
      expect({
        reordered: root([reverseKeys(first), ...rest.map(reverseKeys)]),
        content: Schema.decodeSync(Schema.fromJsonString(Schema.Json))(
          namespace.replace(/^effect-api-query:v2:/u, "")
        ),
      }).toStrictEqual({
        reordered: root(prefix),
        content: jsonRoundTrip(prefix),
      });
    }
  );
});

describe("createRpcQueryUtils semantic keys", () => {
  it.effect(
    "shares cache identity across generated options, key-only operations, and hydration",
    () =>
      Effect.gen(function* shareHydratedCacheIdentity() {
        const client = yield* makeClient();

        const utils = createRpcQueryUtils(group, {
          client,
          keyPrefix: ["app", { z: 2, a: [1] }],
        });

        const options = utils.users.get.queryOptions({ input: { id: 1 } });
        const queryClient = new QueryClient();

        const user = yield* Effect.promise(
          async () => await queryClient.query(options)
        );

        expect(queryClient.getQueryData(options.queryKey)).toStrictEqual(user);
        queryClient.setQueryData(options.queryKey, {
          ...user,
          name: "Updated",
        });
        expect(
          queryClient
            .getQueryCache()
            .find({ queryKey: options.queryKey, exact: true })?.state.data
        ).toStrictEqual({ ...user, name: "Updated" });
        expect(
          queryClient.getQueryCache().findAll({ queryKey: utils.key() })
        ).toHaveLength(1);
        const hydrated = new QueryClient();

        // oxlint-disable-next-line typescript/no-unsafe-assignment, unicorn/prefer-structured-clone
        const wire: ReturnType<typeof dehydrate> = JSON.parse(
          JSON.stringify(dehydrate(queryClient))
        );

        hydrate(hydrated, wire);
        expect(hydrated.getQueryData(options.queryKey)).toStrictEqual({
          ...user,
          name: "Updated",
        });
      })
  );

  it.effect("owns a canonical snapshot of the key prefix", () =>
    Effect.gen(function* freezeCanonicalKeyPrefix() {
      const mutableNamespace = {
        nested: { value: 1 },
        numbers: [-0],
      };

      const keyPrefix = ["app", mutableNamespace] as const;
      const client = yield* makeClient();
      const utils = createRpcQueryUtils(group, { client, keyPrefix });

      mutableNamespace.nested.value = 2;
      mutableNamespace.numbers[0] = 3;

      expect(utils.key()).toStrictEqual([
        'effect-api-query:v2:["app",{"nested":{"value":1},"numbers":[0]}]',
        "rpc",
      ]);
      expect(Object.isFrozen(utils.key())).toBe(true);
    })
  );

  it.effect(
    "builds flat prefix-matchable keys and omits variables from mutation keys",
    () =>
      Effect.gen(function* buildPrefixMatchableKeys() {
        const client = yield* makeClient();

        const utils = createRpcQueryUtils(group, {
          client,
          keyPrefix: ["tenant", 42] as const,
        });

        const queryKey = utils.users.get.queryKey({ input: { id: 1 } });

        expect({
          root: utils.key(),
          branch: utils.users.key(),
          leaf: utils.users.get.key(),
        }).toStrictEqual({
          root: queryKey.slice(0, 2),
          branch: queryKey.slice(0, 3),
          leaf: queryKey.slice(0, 5),
        });
        expect(queryKey.slice(0, 6)).toStrictEqual([
          'effect-api-query:v2:["tenant",42]',
          "rpc",
          "users",
          "get",
          null,
          "query",
        ]);
        expect(utils.users.get.mutationKey()).toStrictEqual([
          'effect-api-query:v2:["tenant",42]',
          "rpc",
          "users",
          "get",
          null,
          "mutation",
        ]);
        expect(utils.users.get.mutationOptions().mutationKey).toBe(
          utils.users.get.mutationKey()
        );
        expect(utils.health.ping.queryKey()).toStrictEqual([
          'effect-api-query:v2:["tenant",42]',
          "rpc",
          "health",
          "ping",
          null,
          "query",
        ]);
      })
  );

  it.effect(
    "builds distinct immutable infinite keys from normalized payloads",
    () =>
      Effect.gen(function* buildImmutableInfiniteKeys() {
        const client = yield* makeClient();

        const utils = createRpcQueryUtils(group, {
          client,
          keyPrefix: ["tenant", 42] as const,
        });

        const infiniteKey = utils.users.get.infiniteKey({ input: { id: 1 } });

        expect(infiniteKey).toStrictEqual([
          'effect-api-query:v2:["tenant",42]',
          "rpc",
          "users",
          "get",
          null,
          "infinite",
          { id: 1, locale: "en" },
        ]);
        expect(infiniteKey).toStrictEqual(
          utils.users.get.infiniteKey({ input: { id: 1, locale: "en" } })
        );

        for (const otherView of [
          utils.users.get.queryKey({ input: { id: 1 } }),
          utils.users.get.mutationKey(),
        ]) {
          expect(infiniteKey).not.toStrictEqual(otherView);
        }

        expect({
          key: Object.isFrozen(infiniteKey),
          payload: Object.isFrozen(infiniteKey.at(-1)),
        }).toStrictEqual({ key: true, payload: true });
        expect(utils.health.ping.infiniteKey()).toStrictEqual([
          'effect-api-query:v2:["tenant",42]',
          "rpc",
          "health",
          "ping",
          null,
          "infinite",
        ]);
      })
  );

  it.effect(
    "constructs and canonically encodes supported query-stable payload Schemas",
    () =>
      Effect.gen(function* encodeQueryStablePayloads() {
        class ClassPayload extends Schema.Class<
          ClassPayload,
          { readonly brand: unique symbol }
        >("ClassPayload")({
          id: Schema.Finite,
        }) {}

        const Struct = Rpc.make("shapes.struct", {
          payload: { id: Schema.Finite, name: Schema.String },
        });

        const Defaulted = Rpc.make("shapes.defaulted", {
          payload: {
            id: Schema.Finite,
            locale: Schema.String.pipe(
              Schema.optionalKey,
              Schema.withConstructorDefault(Effect.succeed("en"))
            ),
          },
        });

        const Transformed = Rpc.make("shapes.transformed", {
          payload: Schema.Struct({ id: Schema.FiniteFromString }),
        });

        const Class = Rpc.make("shapes.class", { payload: ClassPayload });
        const Void = Rpc.make("shapes.void");

        const payloadGroup = RpcGroup.make(
          Struct,
          Defaulted,
          Transformed,
          Class,
          Void
        );

        const client = yield* makeRpcTestClient(payloadGroup, {
          "shapes.class": () => Effect.void,
          "shapes.defaulted": () => Effect.void,
          "shapes.struct": () => Effect.void,
          "shapes.transformed": () => Effect.void,
          "shapes.void": () => Effect.void,
        });

        const utils = createRpcQueryUtils(payloadGroup, {
          client,
          keyPrefix: ["app"] as const,
        });

        expect(
          utils.shapes.struct.queryKey({ input: { id: 1, name: "Ada" } }).at(-1)
        ).toStrictEqual({
          id: 1,
          name: "Ada",
        });
        expect(
          utils.shapes.defaulted.queryKey({ input: { id: 1 } })
        ).toStrictEqual(
          utils.shapes.defaulted.queryKey({ input: { id: 1, locale: "en" } })
        );
        expect(
          utils.shapes.transformed.queryKey({ input: { id: 42 } }).at(-1)
        ).toStrictEqual({ id: "42" });
        expect(
          utils.shapes.class.queryKey({ input: { id: 1 } }).at(-1)
        ).toStrictEqual({
          id: 1,
        });
        expect(utils.shapes.void.queryKey()).toStrictEqual([
          'effect-api-query:v2:["app"]',
          "rpc",
          "shapes",
          "void",
          null,
          "query",
        ]);
      })
  );

  it.effect(
    "sorts object keys and isolates canonical payloads from caller mutation",
    () =>
      Effect.gen(function* isolateCanonicalPayloads() {
        const Nested = Rpc.make("nested.read", {
          payload: {
            z: Schema.String,
            details: Schema.Struct({ z: Schema.Finite, a: Schema.Finite }),
            a: Schema.String,
          },
        });

        const nestedGroup = RpcGroup.make(Nested);

        const client = yield* makeRpcTestClient(nestedGroup, {
          "nested.read": () => Effect.void,
        });

        const utils = createRpcQueryUtils(nestedGroup, {
          client,
          keyPrefix: ["app"] as const,
        });

        const input = { z: "last", details: { z: 2, a: 1 }, a: "first" };

        const key = utils.nested.read.queryKey({ input });
        input.details.a = 99;
        input.a = "changed";

        const canonical = key.at(-1);

        if (
          !Predicate.isObject(canonical) ||
          !Predicate.isObject(canonical["details"])
        ) {
          throw new TypeError("Expected canonical nested payload objects");
        }

        expect(Object.keys(canonical)).toStrictEqual(["a", "details", "z"]);
        expect(Object.keys(canonical["details"])).toStrictEqual(["a", "z"]);
        expect(canonical).toStrictEqual({
          a: "first",
          details: { a: 1, z: 2 },
          z: "last",
        });
        expect({
          key: Object.isFrozen(key),
          payload: Object.isFrozen(canonical),
          details: Object.isFrozen(canonical["details"]),
        }).toStrictEqual({ key: true, payload: true, details: true });
      })
  );

  it.effect(
    "rejects every non-JSON key value synchronously without executing an RPC",
    () =>
      Effect.gen(function* rejectNonJsonKeyValues() {
        let executions = 0;

        const Invalid = Rpc.make("invalid.read", {
          payload: Schema.Struct({ value: Schema.Unknown }),
        });

        const invalidGroup = RpcGroup.make(Invalid);

        const client = yield* makeRpcTestClient(invalidGroup, {
          "invalid.read": () => {
            executions += 1;

            return Effect.void;
          },
        });

        interface Cycle {
          self?: Cycle;
        }

        const cycle: Cycle = {};
        cycle.self = cycle;
        const sparse = ["removed", "present"];
        Reflect.deleteProperty(sparse, "0");
        const inheritedSparse = ["removed", "present"];
        Reflect.deleteProperty(inheritedSparse, "0");
        const inheritedArrayPrototype = { 0: "inherited" };
        Object.setPrototypeOf(inheritedArrayPrototype, Array.prototype);
        Object.setPrototypeOf(inheritedSparse, inheritedArrayPrototype);

        const invalidValues: readonly unknown[] = [
          undefined,
          Number.NaN,
          Number.POSITIVE_INFINITY,
          Number.NEGATIVE_INFINITY,
          1n,
          Symbol("invalid"),
          () => {},
          sparse,
          inheritedSparse,
          cycle,
          new Date(0),
          new Map(),
        ];

        const utils = createRpcQueryUtils(invalidGroup, {
          client,
          keyPrefix: ["app"] as const,
        });

        for (const invalidValue of invalidValues) {
          const error = captureThrown(EffectRpcQueryKeyError, () =>
            utils.invalid.read.queryKey({ input: { value: invalidValue } })
          );

          expect(error).toMatchObject({
            _tag: "EffectRpcQueryKeyError",
            code: "InvalidKeyValue",
            rpcTag: "invalid.read",
          });
          expect(error.cause).toBeInstanceOf(TypeError);

          for (const property of ["encoded", "input", "payload", "value"]) {
            expect(error).not.toHaveProperty(property);
          }
        }

        expect(executions).toBe(0);
      })
  );

  it.effect(
    "classifies construction and encoding failures without retaining payload values",
    () =>
      Effect.gen(function* classifyPayloadKeyFailures() {
        const Construction = Rpc.make("errors.construction", {
          payload: { secret: Schema.Literal("expected") },
        });

        const encodingFailure = new Error("encoding failed");

        const FailingEncoding = Schema.String.pipe(
          Schema.decodeTo(
            Schema.String,
            SchemaTransformation.transform<string, string>({
              decode: (value) => value,
              encode: () => {
                throw encodingFailure;
              },
            })
          )
        );

        const Encoding = Rpc.make("errors.encoding", {
          payload: FailingEncoding,
        });

        const errors = RpcGroup.make(Construction, Encoding);

        const client = yield* makeRpcTestClient(errors, {
          "errors.construction": () => Effect.void,
          "errors.encoding": () => Effect.void,
        });

        const utils = createRpcQueryUtils(errors, {
          client,
          keyPrefix: ["app"] as const,
        });

        const construction = captureThrown(EffectRpcQueryKeyError, () =>
          utils.errors.construction.queryKey({
            input: {
              // @ts-expect-error Runtime construction rejects a secret outside the literal schema.
              secret: "do-not-retain",
            },
          })
        );

        expect(construction).toMatchObject({
          code: "PayloadConstructionFailed",
          rpcTag: "errors.construction",
        });
        expect(construction.cause).toBeDefined();
        expect(construction.message).not.toContain("do-not-retain");

        for (const property of ["input", "payload"]) {
          expect(construction).not.toHaveProperty(property);
        }

        const encoding = captureThrown(EffectRpcQueryKeyError, () =>
          utils.errors.encoding.queryKey({ input: "safe-value" })
        );

        expect(encoding).toMatchObject({
          code: "PayloadEncodingFailed",
          rpcTag: "errors.encoding",
        });

        if (
          !(encoding.cause instanceof Error) ||
          !Cause.isCause(encoding.cause.cause)
        ) {
          throw new Error("Expected the upstream schema failure Cause");
        }

        expect(Cause.squash(encoding.cause.cause)).toBe(encodingFailure);

        for (const property of ["encoded", "payload"]) {
          expect(encoding).not.toHaveProperty(property);
        }
      })
  );

  it("rejects invalid runtime prefixes before returning a utility tree", () => {
    const invalidPrefixes: readonly (readonly [JsonValue, ...JsonValue[]])[] = [
      // @ts-expect-error Runtime validation rejects an empty prefix.
      [],
      // @ts-expect-error Runtime validation rejects undefined prefix values.
      ["app", undefined],
      ["app", Number.NaN],
      // @ts-expect-error Runtime validation rejects Date prefix values.
      ["app", new Date(0)],
    ];

    for (const keyPrefix of invalidPrefixes) {
      expect(() =>
        createRpcQueryUtils(group, {
          client: () => {
            throw new Error(
              "Invalid key prefixes must fail before RPC execution"
            );
          },
          keyPrefix,
        })
      ).toThrow(
        expect.objectContaining<Partial<EffectRpcQueryConfigError>>({
          code: "InvalidKeyPrefix",
        })
      );
    }
  });
});
