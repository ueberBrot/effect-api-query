import { oracleProperty } from "@tanstack/oracles";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  createHydrationRegistry,
  infiniteQueryCodec,
  queryViewCodec,
} from "#effect-api-query/advanced";

import { captureThrown } from "../fixtures/async";
import { observeFilter } from "../fixtures/filter-oracle";
import { makeDocumentViews } from "../fixtures/hydration-views";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import type { profileTree as ProfileTree } from "../fixtures/profile-snapshot";
import { makeQueryClient } from "../fixtures/query-cache";
import {
  trailingSlots,
  View,
  namespace,
  loadProfiles,
} from "../fixtures/query-prefix";
import { Profile } from "../types/docs-hydration-rich";

const layout = "generated-view-keys";

const changes = [
  "original",
  "empty",
  "short",
  "namespace",
  "adapter",
  "path",
  "separator",
  "view",
  "early",
  "branch",
  "unrelated",
] as const;

const slots = [0, 1, 2, 3];

const histories = View.literals.flatMap((view) => [
  ...slots.map((length) => ({ view, change: "original" as const, length })),
  ...changes.slice(1).map((change) => ({ view, change, length: 0 })),
]);

type History = (typeof histories)[number];

const prefixFor = (view: typeof View.Type) => {
  switch (view) {
    case "query":
    case "infinite": {
      return [namespace, "rpc", "profile", "read", null, view];
    }

    case "metadata": {
      return [namespace, "http", "meta-headers", "docs", "read", null, view];
    }

    case "streamed":
    case "live": {
      return [namespace, "rpc", "watch", null, view];
    }

    default: {
      throw new TypeError("Unknown view");
    }
  }
};

const candidate = ({ view, change, length }: History) => {
  const prefix = prefixFor(view);
  const input = { id: 9 };
  const policy = { maxChunks: 1 };

  const replace = (index: number, next: string | undefined) =>
    prefix.map((item, position) => (position === index ? next : item));

  return {
    original: () => [...prefix, ...[input, policy, "extra"].slice(0, length)],
    empty: () => [],
    short: () => prefix.slice(0, -1),
    namespace: () => replace(0, 'effect-api-query:v2:["eu"]'),
    adapter: () => replace(1, view === "metadata" ? "rpc" : "http"),
    path: () => replace(prefix.length - 3, "missing"),
    separator: () => replace(prefix.length - 2, undefined),
    view: () => replace(prefix.length - 1, "other"),
    early: () => [...prefix.slice(0, -3), null, view],
    branch: () => prefix.slice(0, -3),
    unrelated: () => ["local", "entry"],
  }[change]();
};

const expected = ({ view, change, length }: History) => {
  const eligible = change === "original" && length <= trailingSlots[view];

  return {
    prefix: prefixFor(view),
    branch: prefixFor(view).slice(0, -3),
    broad: !["namespace", "adapter", "empty", "unrelated"].includes(change),
    frozen: true,
    codec: eligible,
    registry: eligible,
    customFirst: eligible,
    customLast: eligible,
    matches: eligible ? ["present"] : [],
    nativePrefix: false,
    veto: [eligible ? 1 : 0, 0],
  };
};

const metadata = Schema.Struct({
  data: Schema.String,
  status: Schema.Finite,
  headers: Schema.Record(Schema.String, Schema.String),
});

const loadStreams = Effect.promise(
  async () => await import("../fixtures/stream-policies")
);

const route = Effect.fnUntraced(function* route(
  view: typeof View.Type,
  profile: typeof ProfileTree.profile
) {
  switch (view) {
    case "query": {
      return {
        node: profile,
        codec: queryViewCodec(profile.read, view, Profile),
      };
    }

    case "infinite": {
      return {
        node: profile,
        codec: infiniteQueryCodec(profile.read, {
          page: Profile,
          pageParam: Schema.Int,
        }),
      };
    }

    case "live":
    case "streamed": {
      const { rpc } = yield* loadStreams;

      const codec =
        view === "live"
          ? queryViewCodec(rpc.watch, view, Schema.Int)
          : queryViewCodec(rpc.watch, view, Schema.Array(Schema.Int));

      return { node: rpc, codec };
    }

    case "metadata": {
      const docs = yield* makeDocumentViews();

      return { node: docs, codec: queryViewCodec(docs.read, view, metadata) };
    }

    default: {
      throw new TypeError("Unknown view");
    }
  }
});

const openView = Effect.fnUntraced(function* openView(view: typeof View.Type) {
  const {
    profileTree: { profile },
    customProfileCodec,
  } = yield* loadProfiles;

  const { node, codec } = yield* route(view, profile);

  return { node, codec, customProfileCodec, client: yield* makeQueryClient() };
});

const inspect = Effect.fnUntraced(function* inspect(history: History) {
  const { view } = history;
  const { node, codec, customProfileCodec, client } = yield* openView(view);

  const custom = customProfileCodec();

  const key = candidate(history);
  client.setQueryData(key, "present");

  const { branch, ...matches } = observeFilter(
    client,
    (options) => node.queryFilter({ view, ...options }),
    false
  );

  return {
    prefix: codec.prefix,
    branch,
    broad: client.getQueriesData(node.queryFilter()).length !== 0,
    frozen: Object.isFrozen(codec.prefix),
    codec: codec.matches(key),
    registry: createHydrationRegistry([codec]).matches(key),
    customFirst: createHydrationRegistry([custom, codec]).matches(key),
    customLast: createHydrationRegistry([codec, custom]).matches(key),
    ...matches,
  };
});

oracleProperty({
  owns: [
    "src/core/branch-filter.ts#createBranchFilter",
    "src/core/branch-filter.ts#matcherFor",
    "src/core/hydration.ts#infiniteQueryCodec",
    "src/core/query-prefix-index.ts#hasFixedQueryPrefix",
    "src/core/query-prefix-index.ts#compileQueryPrefix",
    "src/core/query-prefix-index.ts#indexQueryPrefixes",
    "src/core/key-layout.ts#generatedViewKeyLimit",
    "src/core/key-layout.ts#trailingSlots",
    "src/core/key-layout.ts#viewPrefix",
    "src/core/key-layout.ts#viewKey",
    "src/core/key-layout.ts#utilityOperationKey",
    "src/core/key-layout.ts#branchKey",
    "src/core/key-layout.ts#httpKeyNamespace",
    "src/core/key-layout.ts#rpcKeyNamespace",
    "src/core/utility-tree.ts#operationViews",
    "src/core/utility-tree.ts#buildBranch",
    "src/core/utility-tree.ts#insertLeaf",
    "src/core/utility-tree.ts#build",
  ],
  law: {
    statement:
      "A generated view selects exactly its own versioned namespace, adapter, path, terminator and view. Codecs, registries and branch filters admit at most one input plus a stream policy for live or streamed views. A filter without a view accepts all descendants of its branch. Only a matching view reaches the user predicate. Its veto wins.",
    authority:
      "ADR 0059 on the v2 layout and suffix bounds, ADR 0051 on predicate composition and hydration.test.ts on mixed registries.",
    limits:
      "RPC query, infinite, live and streamed prefixes plus HTTP metadata. Zero through three trailing slots, malformed segments, custom codecs first and last, and one seeded QueryClient entry at a time.",
  },
  histories: { enumerated: histories, states: [...View.literals, ...changes] },
  label: ({ view, change, length }) => [view, change, length].join("-"),
  reached: ({ view, change }) => [view, change],
  ...effectChecks(layout, expected, inspect),
  calibrations: [
    corruptObservation(layout, "metadata-original-2", {
      name: "accepted a second metadata slot",
      checkpoint: "customLast",
      value: true,
    }),
    corruptObservation(layout, "streamed-original-2", {
      name: "lost a stream policy",
      checkpoint: "matches",
      value: [],
    }),
    corruptObservation(layout, "live-path-0", {
      name: "called the predicate for an unrelated path",
      checkpoint: "veto",
      value: [1, 0],
    }),
  ],
});

const filterInput = "filter-arguments";
const candidates = ["root", "branch", "leaf", "inputless"] as const;
const supplied = ["absent", "undefined", "value"] as const;

const calls = candidates.flatMap((target) =>
  supplied.map((input) => ({ target, input }))
);

type Call = (typeof calls)[number];

const callFilter = Effect.fnUntraced(function* callFilter({
  target,
  input,
}: Call) {
  const { profileTree } = yield* loadProfiles;
  const { inputlessStreams } = yield* loadStreams;
  const options = { exact: false };

  if (input !== "absent") {
    Reflect.set(options, "input", input === "value" ? { id: 1 } : undefined);
  }

  const call = {
    root: () => profileTree.queryFilter(options),
    branch: () => profileTree.profile.queryFilter(options),
    leaf: () => profileTree.profile.read.queryFilter(options),
    inputless: () =>
      inputlessStreams.watch.queryFilter({ ...options, view: "live" }),
  }[target];

  if (input === "value") {
    return { outcome: captureThrown(TypeError, call).message };
  }

  return { outcome: call().queryKey };
});

oracleProperty({
  owns: [
    "src/core/branch-filter.ts#createBranchFilter",
    "src/core/utility-tree.ts#createLeafFilter",
  ],
  law: {
    statement:
      "A concrete filter input requires an input-bearing leaf and a view. An omitted or undefined input still selects the original root, branch, unqualified leaf or inputless view.",
    authority:
      "ADR 0051 and query-filter.test.ts, rejects an input that cannot narrow the filter.",
    limits:
      "Call a profile root, its branch and leaf, and an inputless live view from JavaScript without relying on TypeScript argument checks.",
  },
  histories: { enumerated: calls, states: [...candidates, ...supplied] },
  label: ({ target, input }) => [target, input].join("-"),
  reached: ({ target, input }) => [target, input],
  ...effectChecks(
    filterInput,
    ({ target, input }: Call) => {
      const prefix = prefixFor("query");

      const prefixByTarget = {
        root: prefix.slice(0, 2),
        branch: prefix.slice(0, 3),
        leaf: prefix.slice(0, -1),
        inputless: [
          'effect-api-query:v2:["inputless"]',
          "rpc",
          "watch",
          null,
          "live",
        ],
      };

      const required = {
        root: "a leaf",
        branch: "a leaf",
        leaf: "a view",
        inputless: "an operation with input",
      };

      return {
        outcome:
          input === "value"
            ? `queryFilter input requires ${required[target]}`
            : prefixByTarget[target],
      };
    },
    callFilter
  ),
  calibrations: [
    corruptObservation(filterInput, "root-value", {
      name: "silently accepted an input",
      checkpoint: "outcome",
      value: "ok",
    }),
  ],
});

const bounded = "generated-prefix-reads";
const reads = View.literals.map((view) => ({ view }));

type Read = (typeof reads)[number];

const observeReads = Effect.fnUntraced(function* observeReads({ view }: Read) {
  const { node, codec, client } = yield* openView(view);
  const complete = prefixFor(view);
  client.setQueryData(complete, 1);
  const short = complete.slice(0, -1);
  let inspected = 0;
  let serialized = 0;

  Object.defineProperty(short, short.length - 1, {
    get: () => {
      inspected += 1;

      return null;
    },
  });

  const prefix = Object.defineProperty([...codec.prefix], "toJSON", {
    value: () => {
      serialized += 1;

      return complete;
    },
  });

  const registry = createHydrationRegistry([{ ...codec, prefix }]);

  const selected = Array.from({ length: 8 }, (_, i) => {
    const filter = node.queryFilter({ view, predicate: () => i % 2 === 0 });

    return client.getQueriesData(filter).length;
  });

  return {
    selected,
    full: registry.matches(complete),
    codec: codec.matches(short),
    short: registry.matches(short),
    inspected,
    serialized,
  };
});

oracleProperty({
  owns: [
    "src/core/query-prefix-index.ts#hasFixedQueryPrefix",
    "src/core/query-prefix-index.ts#indexQueryPrefixes",
    "src/core/branch-filter.ts#matcherFor",
  ],
  law: {
    statement:
      "A generated view needs no serialization. Reject an incomplete key before reading a terminator that has no following view. Reuse the view matcher while keeping consecutive predicates independent.",
    authority:
      "ADRs 0046, 0051 and 0059, hydration.test.ts on matching generated views without serialization.",
    limits:
      "One complete and one truncated key per view. Eight successive filters alternate accepting and vetoing the entry.",
  },
  histories: { enumerated: reads, states: View.literals },
  label: ({ view }) => view,
  reached: ({ view }) => [view],
  ...effectChecks(
    bounded,
    () => ({
      selected: [1, 0, 1, 0, 1, 0, 1, 0],
      full: true,
      codec: false,
      short: false,
      inspected: 0,
      serialized: 0,
    }),
    observeReads
  ),
  calibrations: [
    corruptObservation(bounded, "query", {
      name: "re-read an incomplete path",
      checkpoint: "inspected",
      value: 1,
    }),
    corruptObservation(bounded, "infinite", {
      name: "serialized a generated prefix",
      checkpoint: "serialized",
      value: 1,
    }),
  ],
});
