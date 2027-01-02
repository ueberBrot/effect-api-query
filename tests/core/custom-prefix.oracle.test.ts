import { oracleProperty } from "@tanstack/oracles";
import * as Effect from "effect/Effect";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";

import { createHydrationRegistry } from "#effect-api-query/advanced";

import { roundTripJson } from "../fixtures/hydration";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import { makeHydrationClients } from "../fixtures/query-cache";
import { loadProfiles, namespace } from "../fixtures/query-prefix";
import { Profile } from "../types/docs-hydration-rich";

const custom = "custom-view-prefix";

const paths = {
  scalar: [4, "rpc", "read", null],
  version: ["app", "rpc", "read", null],
  adapter: [namespace, "app", "read", null],
  separator: [namespace, "rpc", "read", "no"],
  path: [namespace, "rpc", 5, null],
  other: [namespace, "rpc", "read", null],
};

const selectors = ["object", ...Record.keys(paths)] as const;

const changes = [
  "prefix",
  "input",
  "extra",
  "incomplete",
  "different",
] as const;

const keys = selectors.flatMap((kind) =>
  changes.map((change) => ({ kind, change }))
);

type History = (typeof keys)[number];

const expected = ({ change, kind }: History) => {
  const accepts = change !== "incomplete" && change !== "different";

  return {
    codec: kind === "other" ? null : accepts,
    first: accepts,
    last: accepts,
  };
};

const inspect = Effect.fnUntraced(function* inspect({ change, kind }: History) {
  const {
    makeProfileRegistry,
    customProfileCodec,
    profileScope,
    reorderedScope,
  } = yield* loadProfiles;

  const generated = makeProfileRegistry();
  const path = kind === "object" ? profileScope : paths[kind];
  const codec = customProfileCodec(path);
  const view = kind === "other" ? "local" : "query";

  const entry =
    kind === "other" ? { ...codec, prefix: [...path, view] } : codec;

  const first = createHydrationRegistry([entry, generated]);
  const last = createHydrationRegistry([generated, entry]);
  const base = kind === "object" ? reorderedScope : path;
  const prefix = [...base, view];

  const key = {
    prefix,
    input: [...prefix, 1],
    extra: [...prefix, 1, 2, 3],
    incomplete: base,
    different:
      kind === "object"
        ? ["custom", { region: "eu", id: "1" }, view]
        : [...base, "changed"],
  }[change];

  return {
    codec: kind === "other" ? null : codec.matches(key),
    first: first.matches(key),
    last: last.matches(key),
  };
});

oracleProperty({
  owns: [
    "src/core/key-layout.ts#generatedViewKeyLimit",
    "src/core/query-prefix-index.ts#compileQueryPrefix",
    "src/core/query-prefix-index.ts#indexQueryPrefixes",
    "src/core/query-prefix-index.ts#indexHashedPrefixes",
  ],
  law: {
    statement:
      "An application prefix matches each complete segment by TanStack key value, regardless of object field order. Extra descendants are allowed. A custom prefix in either position keeps these semantics in a mixed registry.",
    authority:
      "ADR 0047 decision 5, ADR 0059 and the custom prefix matching cases in hydration.test.ts and query-prefix-index.test.ts.",
    limits:
      "JSON keys with a custom object or one departure from the generated layout. A hand-authored view outside the supported view names is checked only through registry composition.",
  },
  histories: { enumerated: keys, states: [...selectors, ...changes] },
  label: ({ kind, change }) => [kind, change].join("-"),
  reached: ({ kind, change }) => [kind, change],
  ...effectChecks(custom, expected, inspect),
  calibrations: [
    corruptObservation(custom, "object-prefix", {
      name: "compared object references",
      checkpoint: "first",
      value: false,
    }),
    corruptObservation(custom, "object-different", {
      name: "coerced a string id",
      checkpoint: "codec",
      value: true,
    }),
    corruptObservation(custom, "separator-extra", {
      name: "bounded a custom prefix",
      checkpoint: "last",
      value: false,
    }),
  ],
});

const longest = "overlapping-view-prefixes";
const orders = ["short-first", "long-first"] as const;
const scopes = ["direct", "composed"] as const;

const pairs = orders.flatMap((order) =>
  scopes.map((scope) => ({ order, scope }))
);

type Pair = (typeof pairs)[number];

const restore = Effect.fnUntraced(function* restore({ order, scope }: Pair) {
  const { customProfileCodec, makeProfileRegistry, profileTree, profile } =
    yield* loadProfiles;

  const short = { ...customProfileCodec(["app"]), schema: Schema.String };
  const long = customProfileCodec(["app", "query", { region: "eu", id: 1 }]);
  const entry = scope === "composed" ? createHydrationRegistry([long]) : long;
  const generated = makeProfileRegistry();

  const registry = createHydrationRegistry(
    order === "short-first"
      ? [short, generated, entry]
      : [entry, generated, short]
  );

  const { server, browser } = yield* makeHydrationClients();
  const general = ["app", "query", { id: 2, region: "eu" }];
  const specific = ["app", "query", { id: 1, region: "eu" }, "query", 1];
  const built = profileTree.profile.read.queryKey({ input: { id: 2 } });
  server.setQueryData(general, "plain");
  server.setQueryData(specific, profile(1));
  server.setQueryData(built, profile(2));

  const wire = yield* roundTripJson(registry, server, browser);

  const read = (key: typeof specific | typeof built) => {
    const data = browser.getQueryData(key);

    return data instanceof Profile ? data.name : null;
  };

  return {
    count: wire.queries.length,
    general: browser.getQueryData(general),
    specific: read(specific),
    built: read(built),
  };
});

oracleProperty({
  owns: [
    "src/core/query-prefix-index.ts#indexHashedPrefixes",
    "src/core/hydration.ts#createHydrationRegistry",
    "src/core/hydration.ts#buildHydrationRegistry",
  ],
  law: {
    statement:
      "The longest matching custom prefix chooses the schema in both directions. A shorter sibling and a generated view still use their own codecs after JSON transfer.",
    authority:
      "ADR 0047 decision 5 on the longest match and flattening a nested registry.",
    limits:
      "A string prefix, an object-valued extension for profiles and a generated profile codec. Register both orders with the longer codec direct or nested.",
  },
  histories: { enumerated: pairs, states: [...orders, ...scopes] },
  label: ({ order, scope }) => [order, scope].join("-"),
  reached: ({ order, scope }) => [order, scope],
  ...effectChecks(
    longest,
    () => ({
      count: 3,
      general: "plain",
      specific: "Ada 1",
      built: "Ada 2",
    }),
    restore
  ),
  calibrations: [
    corruptObservation(longest, "short-first-composed", {
      name: "lost a more specific codec after composition",
      checkpoint: "specific",
      value: null,
    }),
  ],
});
