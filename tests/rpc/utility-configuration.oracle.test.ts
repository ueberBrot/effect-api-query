import { oracleProperty } from "@tanstack/oracles";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";

import {
  createRpcQueryUtils,
  EffectRpcQueryConfigError,
} from "#effect-api-query";
import { prepareInput } from "#effect-api-query/advanced";

import { captureThrown } from "../fixtures/async";
import { group, makeUnusedRpcClient } from "../fixtures/effect-rpc";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import {
  configureTags,
  duplicateRequestGroup,
  invalidSegments,
  redactedGroup,
  tagContract,
  unusedLayer,
} from "../fixtures/rpc-configuration";
import type { KeyedNode } from "../fixtures/utility-descriptors";
import { isLazyLeafProperty } from "../fixtures/utility-descriptors";

const paths = "rpc-utility-paths";
const positions = ["first", "inside", "final"] as const;

const forbidden = invalidSegments.flatMap((segment) =>
  positions.map((position) => {
    const rpcTag = {
      first: `${segment}.read`,
      inside: `a.${segment}.read`,
      final: `a.${segment}`,
    }[position];

    return { position, rpcTag, earlier: ["other"], path: null };
  })
);

const collisions = [
  {
    position: "parent",
    rpcTag: "users.by.id",
    earlier: ["users"],
    path: "users",
  },
  {
    position: "parent",
    rpcTag: "users.by.id",
    earlier: ["users.name", "users.by"],
    path: "users.by",
  },
  {
    position: "descendant",
    rpcTag: "users",
    earlier: ["users.by.id", "users.name"],
    path: "users.by.id",
  },
  {
    position: "descendant",
    rpcTag: "users.by",
    earlier: ["users.name", "users.by.id"],
    path: "users.by.id",
  },
  {
    position: "duplicate",
    rpcTag: "duplicates.read",
    earlier: ["duplicates.read"],
    path: "duplicates.read",
  },
  {
    position: "layer",
    rpcTag: "dispose",
    earlier: ["users.by"],
    path: "dispose",
  },
  {
    position: "layer",
    rpcTag: "dispose.read",
    earlier: ["users.by"],
    path: "dispose",
  },
] as const;

const conflicts = [...forbidden, ...collisions];

type Conflict = (typeof conflicts)[number];

const reject = ({ position, earlier, rpcTag }: Conflict) =>
  Effect.sync(() => {
    const tags = [...earlier, rpcTag];

    const project = () => {
      if (position === "duplicate") {
        const duplicate = duplicateRequestGroup();

        return createRpcQueryUtils(duplicate, {
          client: makeUnusedRpcClient(duplicate),
        });
      }

      if (position === "layer") {
        return createRpcQueryUtils(tagContract(tags), { layer: unusedLayer });
      }

      return configureTags(tags)();
    };

    const error = captureThrown(EffectRpcQueryConfigError, project);

    return {
      code: error.code,
      tag: error.rpcTag,
      path: error.path ?? null,
      duplicate: error.message.includes("duplicates utility path"),
    };
  });

oracleProperty({
  owns: [
    "src/core/utility-path.ts#createTrieNode",
    "src/core/utility-path.ts#validateUtilityPaths",
    "src/core/utility-tree.ts#createUtilityTree",
  ],
  law: {
    statement:
      "Reject every empty or reserved path segment before returning the tree. Report both the conflicting operation and the first existing path for parent, descendant and duplicate collisions. A Layer owns the root dispose path.",
    authority:
      "ADRs 0003, 0046, 0051 and 0060 plus the RPC factory error codes.",
    limits:
      "Every forbidden segment in three positions, siblings, exact duplicates with distinct request entries, both declaration orders, and direct or nested dispose operations.",
  },
  histories: {
    enumerated: conflicts,
    states: [...positions, "parent", "descendant", "duplicate", "layer"],
  },
  reached: ({ position }) => [position],
  label: ({ position, rpcTag, path }) =>
    [position, rpcTag, path ?? "reserved"].join("-"),
  ...effectChecks(
    paths,
    ({ rpcTag, path, position }: Conflict) => ({
      code: path === null ? "InvalidRpcPath" : "RpcPathCollision",
      tag: rpcTag,
      path,
      duplicate: position === "duplicate",
    }),
    reject
  ),
  calibrations: [
    corruptObservation(paths, "descendant-users-users.by.id", {
      name: "reported the last sibling",
      checkpoint: "path",
      value: "users.name",
    }),
    corruptObservation(paths, "inside-a.queryFilter.read-reserved", {
      name: "failed to reserve a filter method",
      checkpoint: "code",
      value: "ok",
    }),
  ],
});

const lifecycle = "rpc-dispose-namespace";

const names = [
  "dispose",
  "dispose.by",
  "users.dispose",
  "disposeLater",
  "Key.toString",
  "teams.team-name",
  "teams.project.by-id",
] as const;

const accepted = names.flatMap((name) =>
  name.startsWith("dispose.") || name === "dispose"
    ? [{ name, owned: false }]
    : [
        { name, owned: false },
        { name, owned: true },
      ]
);

type Allowed = (typeof accepted)[number];

const hasKey = <T>(value: T): value is T & KeyedNode =>
  Predicate.hasProperty(value, "key") && Predicate.isFunction(value.key);

const describePath = (tree: KeyedNode, name: string) => {
  let node = tree;

  return name.split(".").map((segment) => {
    const lazy = isLazyLeafProperty(node, segment);

    if (!Predicate.hasProperty(node, segment)) {
      throw new TypeError(`Missing property ${segment}`);
    }

    const child = node[segment];

    if (!hasKey(child)) {
      throw new TypeError(`Missing key for ${segment}`);
    }

    const stable = node[segment] === child && Object.isFrozen(child);
    node = child;

    return { key: child.key(), lazy, stable };
  });
};

const root = ['effect-api-query:v2:["app"]', "rpc"];

const pathFor = (name: string) => {
  const segments = name.split(".");

  return segments.map((_, index) => {
    const lazy = index === segments.length - 1;
    const parts = segments.slice(0, index + 1);

    return {
      key: lazy ? [...root, ...parts, null] : [...root, ...parts],
      lazy,
      stable: true,
    };
  });
};

const accept = ({ name, owned }: Allowed) =>
  Effect.promise(async () => {
    const tags = [name, "posts.list", "posts.read"];

    const tree = owned
      ? createRpcQueryUtils(tagContract(tags), {
          layer: unusedLayer,
          keyPrefix: ["app"],
        })
      : configureTags(tags)();

    const closing = Symbol.asyncDispose in tree;

    try {
      return {
        root: tree.key(),
        frozen: Object.isFrozen(tree),
        closing,
        aliases:
          closing &&
          "dispose" in tree &&
          tree[Symbol.asyncDispose] === tree.dispose,
        paths: tags.map((tag) => describePath(tree, tag)),
      };
    } finally {
      if (closing) {
        await tree[Symbol.asyncDispose]();
      }
    }
  });

oracleProperty({
  owns: [
    "src/core/utility-tree.ts#createUtilityTree",
    "src/core/utility-tree.ts#buildBranch",
    "src/core/utility-tree.ts#freezeBranch",
    "src/core/utility-tree.ts#key",
    "src/core/utility-tree.ts#insertLeaf",
    "src/core/utility-tree.ts#build",
    "src/core/leaf-recipe.ts#defineLeaf",
    "src/core/leaf-recipe.ts#get",
    "src/core/utility-path.ts#validateUtilityPaths",
  ],
  law: {
    statement:
      "Valid paths retain their literal names and keys. Frozen branches expose enumerable getters for their memoized frozen leaves. Only Layer-backed utilities own an async disposer and it aliases dispose. Ready clients can use dispose as a regular RPC name.",
    authority:
      "ADRs 0003, 0046 and 0060 on valid paths, freezing and Layer lifetimes.",
    limits:
      "Ready and Layer-backed trees, dotted names, case and punctuation. Dispose without starting any request.",
  },
  histories: { enumerated: accepted, states: ["layer", "ready", ...names] },
  label: ({ name, owned }) => [name, owned ? "layer" : "ready"].join("-"),
  reached: ({ name, owned }) => [name, owned ? "layer" : "ready"],
  ...effectChecks(
    lifecycle,
    ({ owned, name }: Allowed) => ({
      root,
      frozen: true,
      closing: owned,
      aliases: owned,
      paths: [name, "posts.list", "posts.read"].map(pathFor),
    }),
    accept
  ),
  calibrations: [
    corruptObservation(lifecycle, "users.dispose-layer", {
      name: "lost the symbol alias",
      checkpoint: "aliases",
      value: false,
    }),
  ],
});

const encoders = "rpc-encoder-registration";

const encodings = [
  "required",
  "missing",
  "undefined",
  "noncallable",
  "extra",
  "absent",
  "unary",
  "stream",
  "inherited",
  "replaced",
] as const;

const profiles = encodings.map((mode) => ({ mode }));

type Profile = (typeof profiles)[number];

const contract = group.merge(redactedGroup);

const run = ({ mode }: Profile) =>
  Effect.sync(() => {
    const client = makeUnusedRpcClient(contract);
    const calls: string[] = [];

    const required = () => {
      calls.push("required");

      return "account";
    };

    const custom = ({
      id,
      locale,
    }: {
      id: number;
      locale?: string | undefined;
    }) => {
      calls.push(`${String(id)}-${String(locale)}`);

      return id;
    };

    const keyEncoders = { "secrets.read": required };

    const edit = {
      missing: () => Reflect.deleteProperty(keyEncoders, "secrets.read"),
      undefined: () => Reflect.set(keyEncoders, "secrets.read", undefined),
      noncallable: () => Reflect.set(keyEncoders, "users.get", {}),
      extra: () => Reflect.set(keyEncoders, "missing", custom),
      absent: () => Reflect.set(keyEncoders, "missing", undefined),
      unary: () => Reflect.set(keyEncoders, "health.ping", custom),
      stream: () => Reflect.set(keyEncoders, "events.watch", custom),
      inherited: () => {
        Object.setPrototypeOf(keyEncoders, { "users.get": custom });
      },
      replaced: () => Reflect.set(keyEncoders, "users.get", custom),
    };

    if (mode !== "required") {
      edit[mode]();
    }

    const create = () => createRpcQueryUtils(contract, { client, keyEncoders });
    let tree: ReturnType<typeof create>;

    try {
      tree = create();
    } catch (error) {
      if (error instanceof EffectRpcQueryConfigError) {
        return { code: error.code, tag: error.rpcTag, calls };
      }

      if (error instanceof TypeError) {
        return { code: error.message, calls };
      }

      throw error;
    }

    const factoryCalls = calls.length;
    Reflect.set(keyEncoders, "users.get", () => 42);
    Reflect.deleteProperty(keyEncoders, "secrets.read");
    const { get } = tree.users;
    const prepared = prepareInput(get, { id: 1 });
    const key = get.queryKey({ input: prepared });
    const { read } = tree.secrets;

    const redacted = read.queryOptions({
      input: { secret: Redacted.make("fixture") },
    }).queryKey;

    return {
      factoryCalls,
      key: key.at(-1),
      reused:
        get.queryOptions({ input: prepared }).queryKey.at(-1) === key.at(-1),
      redacted: redacted.at(-1),
      calls,
    };
  });

const expected = ({ mode }: Profile) => {
  if (mode === "missing" || mode === "undefined") {
    return { code: "MissingKeyEncoder", tag: "secrets.read", calls: [] };
  }

  if (mode === "noncallable") {
    return { code: "Key encoders must be functions", calls: [] };
  }

  if (mode === "extra" || mode === "unary" || mode === "stream") {
    return {
      code: "UnknownKeyEncoder",
      tag: { extra: "missing", unary: "health.ping", stream: "events.watch" }[
        mode
      ],
      calls: [],
    };
  }

  const custom = mode === "replaced";

  return {
    factoryCalls: 0,
    key: custom ? 1 : { id: 1, locale: "en" },
    reused: true,
    redacted: "account",
    calls: custom ? ["1-en", "required"] : ["required"],
  };
};

oracleProperty({
  owns: [
    "src/core/utility-tree.ts#normalizeKeyEncoders",
    "src/core/utility-tree.ts#createUtilityTree",
    "src/core/prepared-input.ts#prepareValue",
  ],
  law: {
    statement:
      "Check all own encoders before returning the tree without invoking any encoder. Enforce required encoders and reject unknown, inputless or noncallable entries. Snapshot registration, supply normalized input and reuse prepared identity after callers edit the map.",
    authority:
      "ADRs 0006, 0031, 0046 and 0073 and the custom key encoders guide.",
    limits:
      "A merged RPC group with required and optional input encoders, plus inputless unary and stream leaves. Omitted, inherited and explicitly undefined entries.",
  },
  histories: { enumerated: profiles, states: encodings },
  label: ({ mode }) => mode,
  reached: ({ mode }) => [mode],
  ...effectChecks(encoders, expected, run),
  calibrations: [
    corruptObservation(encoders, "replaced", {
      name: "used a later encoder",
      checkpoint: "key",
      value: 42,
    }),
    corruptObservation(encoders, "missing", {
      name: "built the tree without its required encoder",
      checkpoint: "code",
      value: "ok",
    }),
  ],
});
