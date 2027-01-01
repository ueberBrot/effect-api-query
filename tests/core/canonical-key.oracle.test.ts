import { oracleProperty } from "@tanstack/oracles";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

import {
  createRpcQueryUtils,
  EffectRpcQueryKeyError,
  EffectRpcQueryConfigError,
} from "#effect-api-query";
import { createQueryFilter, prepareInput } from "#effect-api-query/advanced";

import { captureThrown } from "../fixtures/async";
import { looseContract, makeUnusedRpcClient } from "../fixtures/effect-rpc";
import {
  isJson,
  isCanonical,
  invalidKeyValues,
  keyErrors,
} from "../fixtures/key-values";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import { namespace } from "../fixtures/query-prefix";

const identity = "canonical-input";

const routes = [
  "schema",
  "prepared",
  "custom",
  "custom-prepared",
  "projection",
  "prefix",
] as const;

const examples = [
  {
    name: "repeated",
    make: () => {
      const row = { y: true, b: null, a: -0 };

      return { z: [row, row], a: 2 };
    },
    wire: '{"a":2,"z":[{"a":0,"b":null,"y":true},{"a":0,"b":null,"y":true}]}',
  },
  {
    name: "empty-prototype",
    make: () => {
      const obj = { b: "x", a: [-0] };
      Object.setPrototypeOf(obj, null);

      return obj;
    },
    wire: '{"a":[0],"b":"x"}',
  },
  {
    name: "primitives",
    make: () => ["text", null, false, true, -2, 3.5],
    wire: '["text",null,false,true,-2,3.5]',
  },
  {
    name: "shared-array",
    make: () => {
      const tags = ["east", -0];

      return [tags, tags];
    },
    wire: '[["east",0],["east",0]]',
  },
  { name: "zero", make: () => -0, wire: "0" },
  { name: "null-value", make: () => null, wire: "null" },
  { name: "false", make: () => false, wire: "false" },
  { name: "empty-string", make: () => "", wire: '""' },
  {
    name: "optional",
    make: () => ({ a: undefined, b: [{ missing: undefined }] }),
    wire: '{"b":[{}]}',
  },
  ...Object.entries(invalidKeyValues).map(([name, make]) => ({
    name,
    make,
    wire: null,
  })),
];

const values = new Map(examples.map((item) => [item.name, item]));

const histories = examples.flatMap(({ name }) =>
  routes.map((route) => ({ name, route }))
);

type History = (typeof histories)[number];

const model = ({ name, route }: History) => {
  const { wire } = getExample(name);

  const allowed =
    wire !== null &&
    (name !== "optional" || route === "prepared" || route === "schema");

  if (allowed) {
    return {
      wire: route === "prefix" ? `effect-api-query:v2:["scope",${wire}]` : wire,
      frozen: true,
      independent: true,
    };
  }

  if (route === "prefix") {
    return { code: "InvalidKeyPrefix", cause: true };
  }

  if (route === "projection") {
    return { code: "TypeError" };
  }

  return { code: "InvalidKeyValue", tag: "read", cause: true };
};

const getExample = (name: string) => {
  const item = values.get(name);

  if (item === undefined) {
    throw new Error("Unknown example");
  }

  return item;
};

const inspect = ({ name, route }: History) =>
  Effect.sync(() => {
    const input = getExample(name).make();
    const client = makeUnusedRpcClient(looseContract);
    const options = { client, keyPrefix: ["scope"] as const };
    const callbacks = { read: () => null };
    Reflect.set(callbacks, "read", () => input);
    const custom = route === "custom" || route === "custom-prepared";

    const run = () => {
      if (route === "prefix") {
        Reflect.set(options, "keyPrefix", ["scope", input]);

        return createRpcQueryUtils(looseContract, options).key();
      }

      const { read } = createRpcQueryUtils(
        looseContract,
        custom ? { client, keyEncoders: callbacks } : { client }
      );

      if (route === "projection") {
        return createQueryFilter(read, "query", callbacks.read)(input).queryKey;
      }

      if (route === "prepared" || route === "custom-prepared") {
        return read.queryOptions({ input: prepareInput(read, input) }).queryKey;
      }

      return read.queryKey({ input });
    };

    let key: ReturnType<typeof run>;

    try {
      key = run();
    } catch (error) {
      if (error instanceof EffectRpcQueryKeyError) {
        return {
          code: error.code,
          tag: error.rpcTag,
          cause: error.cause instanceof TypeError,
        };
      }

      if (error instanceof EffectRpcQueryConfigError) {
        return { code: error.code, cause: error.cause instanceof TypeError };
      }

      if (error instanceof TypeError) {
        return { code: error.name };
      }

      throw error;
    }

    const independent =
      !Predicate.isObjectOrArray(input) ||
      Reflect.set(input, Array.isArray(input) ? "0" : "a", "replacement");

    return {
      wire: route === "prefix" ? key[0] : JSON.stringify(key.at(-1)),
      frozen: isJson(key) && isCanonical(key),
      independent,
    };
  });

oracleProperty({
  owns: [
    "src/core/canonical-key.ts#canonicalizeValue",
    "src/core/canonical-key.ts#canonicalize",
    "src/core/canonical-key.ts#canonicalizeArray",
    "src/core/canonical-key.ts#canonicalizeOmittingUndefined",
    "src/core/canonical-key.ts#copyArray",
    "src/core/canonical-key.ts#copyPlainObject",
    "src/core/prepared-input.ts#prepareValue",
    "src/core/utility-path.ts#normalizeUtilityKeyPrefix",
  ],
  law: {
    statement:
      "Every supported key path copies canonical JSON, preserving repeated children, sorting object properties and normalizing negative zero. Only the default Schema encoding drops undefined object members. Invalid values fail at the boundary where the caller supplied them.",
    authority:
      "ADRs 0006, 0031, 0059 and 0073 on semantic JSON, prepared input and prefix isolation.",
    limits:
      "Six public paths, including a projected filter. Compare literal JSON and deep freezing after a write to the original input. Invalid runtime values include sparse and cyclic containers, non-finite numbers and explicit undefined array slots.",
  },
  histories: { enumerated: histories, states: [...routes, ...values.keys()] },
  label: ({ name, route }) => [route, name].join("-"),
  reached: ({ name, route }) => [route, name],
  ...effectChecks(identity, model, inspect),
  calibrations: [
    corruptObservation(identity, "schema-repeated", {
      name: "lost a shared child",
      checkpoint: "wire",
      value: "{}",
    }),
    corruptObservation(identity, "prefix-empty-prototype", {
      name: "returned a mutable prefix",
      checkpoint: "frozen",
      value: false,
    }),
    corruptObservation(identity, "custom-optional", {
      name: "accepted an undefined custom field",
      checkpoint: "code",
      value: "ok",
    }),
  ],
});

const failures = "key-failure-stage";

const failed = [
  { stage: "construction", code: "PayloadConstructionFailed" },
  { stage: "encoding", code: "PayloadEncodingFailed" },
  { stage: "custom", code: "KeyEncoderFailed" },
] as const;

const attempts = failed.flatMap(({ stage, code }) =>
  ["key", "prepare"].map((via) => ({ stage, code, via }))
);

type Attempt = (typeof attempts)[number];

const observe = ({ stage, via }: Attempt) =>
  Effect.sync(() => {
    const failure = new Error("encoder failed");
    const client = makeUnusedRpcClient(keyErrors);

    const { errors } = createRpcQueryUtils(
      keyErrors,
      stage === "custom"
        ? {
            client,
            keyEncoders: {
              "errors.encoding": () => {
                throw failure;
              },
            },
          }
        : { client }
    );

    const text = "do-not-retain";
    const raw = { secret: "expected" } as const;
    Reflect.set(raw, "secret", text);

    const call = () => {
      if (stage === "construction") {
        return via === "key"
          ? errors.construction.queryKey({ input: raw })
          : prepareInput(errors.construction, raw);
      }

      return via === "key"
        ? errors.encoding.queryKey({ input: text })
        : prepareInput(errors.encoding, text);
    };

    const error = captureThrown(EffectRpcQueryKeyError, call);

    return {
      code: error.code,
      tag: error.rpcTag,
      cause:
        stage === "custom"
          ? error.cause === failure
          : error.cause !== undefined,
      retained:
        error.message.includes(text) ||
        ["input", "encoded", "payload", "value"].some(
          (field) => field in error
        ),
    };
  });

oracleProperty({
  owns: [
    "src/core/prepared-input.ts#prepareValue",
    "src/rpc/operation.ts#createRpcInput",
  ],
  law: {
    statement:
      "Report the operation and the stage of a synchronous key failure, preserve the underlying cause and omit input from the message and direct error fields.",
    authority: "ADR 0006 and the public EffectRpcQueryKeyError codes.",
    limits:
      "Literal construction, Schema transform and throwing user encoder. Direct keys and prepared input.",
  },
  histories: {
    enumerated: attempts,
    states: ["prepare", "key", ...failed.map(({ stage }) => stage)],
  },
  label: ({ stage, via }) => [stage, via].join("-"),
  reached: ({ stage, via }) => [stage, via],
  ...effectChecks(
    failures,
    ({ stage, code }: Attempt) => ({
      code,
      tag: stage === "construction" ? "errors.construction" : "errors.encoding",
      cause: true,
      retained: false,
    }),
    observe
  ),
  calibrations: [
    corruptObservation(failures, "custom-prepare", {
      name: "classified a custom failure as Schema encoding",
      checkpoint: "code",
      value: "PayloadEncodingFailed",
    }),
  ],
});

const boundary = "namespace-shape";

const invalidPrefixes = new Map<string, unknown>([
  ["empty", []],
  ["undefined", undefined],
  ["scalar", "tenant"],
  ["null", null],
  ["object", { 0: "tenant", length: 1 }],
]);

const prefixCases = ["standard", ...invalidPrefixes.keys()].map((name) => ({
  name,
}));

const checkPrefix = ({ name }: (typeof prefixCases)[number]) =>
  Effect.sync(() => {
    const options = { client: makeUnusedRpcClient(looseContract) };
    const create = () => createRpcQueryUtils(looseContract, options);

    if (name === "standard") {
      return { root: create().key() };
    }

    Reflect.set(options, "keyPrefix", invalidPrefixes.get(name));
    const error = captureThrown(EffectRpcQueryConfigError, create);

    return { code: error.code, details: error.cause !== undefined };
  });

oracleProperty({
  owns: [
    "src/core/utility-path.ts#normalizeUtilityKeyPrefix",
    "src/core/key-layout.ts#utilityRootKey",
  ],
  law: {
    statement:
      "An omitted prefix uses the empty namespace. Supplying a prefix requires a nonempty array. Reject the wrong shape before creating the tree or attempting to encode any member.",
    authority: "ADR 0059 and the RPC factory reference for keyPrefix.",
    limits:
      "Runtime calls without a prefix, with explicit undefined, null, a string, an empty tuple or an array-like object.",
  },
  histories: {
    enumerated: prefixCases,
    states: prefixCases.map(({ name }) => name),
  },
  label: ({ name }) => name,
  reached: ({ name }) => [name],
  ...effectChecks(
    boundary,
    ({ name }: (typeof prefixCases)[number]) =>
      name === "standard"
        ? { root: [namespace, "rpc"] }
        : { code: "InvalidKeyPrefix", details: false },
    checkPrefix
  ),
  calibrations: [
    corruptObservation(boundary, "standard", {
      name: "lost the default namespace",
      checkpoint: "root",
      value: ["rpc"],
    }),
  ],
});
