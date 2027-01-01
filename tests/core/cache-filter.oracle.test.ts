import { oracleProperty } from "@tanstack/oracles";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

import { createRpcQueryUtils } from "#effect-api-query";
import { createQueryFilter, prepareInput } from "#effect-api-query/advanced";

import { makeUnusedRpcClient } from "../fixtures/effect-rpc";
import type { FilterOptions } from "../fixtures/filter-oracle";
import { filterChecks } from "../fixtures/filter-oracle";
import { encodeUserId } from "../fixtures/query-filter";

const group = RpcGroup.make(
  Rpc.make("users.get", {
    payload: {
      id: Schema.FiniteFromString,
      locale: Schema.optionalKey(Schema.String),
    },
    success: Schema.String,
  })
);

const tree = (region: string) =>
  createRpcQueryUtils(group, {
    client: makeUnusedRpcClient(group),
    keyPrefix: [{ region }],
  });

const regions = ["west", "east"] as const;

const inputs = [1, 2].flatMap((id) => [
  { id },
  { id, locale: "en" },
  { id, locale: "de" },
]);

const entries = regions.flatMap((region) =>
  inputs.map((input) => ({ region, input }))
);

type Entry = (typeof entries)[number];

type Selection =
  | "raw"
  | "prepared"
  | "projection"
  | "root"
  | "root-view"
  | "branch"
  | "branch-view"
  | "leaf"
  | "view";

interface History {
  target: Entry;
  selection: Selection;
  exact: boolean;
  stored?: Entry;
}

const flags = [false, true];

const histories = (selections: Selection[], targets = entries): History[] =>
  selections.flatMap((selection) =>
    targets.flatMap((target) =>
      flags.map((exact) => ({ selection, target, exact }))
    )
  );

const westernId: Entry[] = [{ region: "west", input: { id: 1 } }];

const collisions = histories(
  ["raw", "projection", "root", "branch", "leaf", "view"],
  westernId
).flatMap((history) => entries.map((stored) => ({ ...history, stored })));

const label = ({ region, input }: Entry) => region + JSON.stringify(input);

const candidates = ({ stored }: History) =>
  stored === undefined ? entries : [stored];

const model = (history: History) => {
  const { target, selection, exact } = history;

  return candidates(history)
    .filter(({ region, input }) => {
      if (region !== target.region) {
        return false;
      }

      if (
        selection === "root" ||
        selection === "root-view" ||
        selection === "branch-view" ||
        selection === "branch" ||
        selection === "leaf" ||
        selection === "view"
      ) {
        return !exact;
      }

      const locale =
        selection === "projection" ? undefined : target.input.locale;

      return (
        input.id === target.input.id &&
        ((selection === "projection" && !exact) || input.locale === locale)
      );
    })
    .map(label);
};

const select = (
  rpc: ReturnType<typeof tree>,
  { target: { input }, selection }: History,
  options: FilterOptions
) => {
  const leaf = rpc.users.get;

  return {
    root: () => rpc.queryFilter(options),
    "root-view": () => rpc.queryFilter({ ...options, view: "query" }),
    "branch-view": () => rpc.users.queryFilter({ ...options, view: "query" }),
    branch: () => rpc.users.queryFilter(options),
    view: () => leaf.queryFilter({ ...options, view: "query" }),
    leaf: () => leaf.queryFilter(options),
    projection: () =>
      createQueryFilter(leaf, "query", encodeUserId)(input.id, options),
    raw: () => leaf.queryFilter({ ...options, view: "query", input }),
    prepared: () =>
      leaf.queryFilter({
        ...options,
        view: "query",
        input: prepareInput(leaf, input),
      }),
  }[selection]();
};

const checks = (id: string, enumerated: History[]) =>
  filterChecks(
    id,
    enumerated,
    model,
    (history, seed) => {
      const trees = { west: tree("west"), east: tree("east") };

      for (const entry of candidates(history)) {
        const key = trees[entry.region].users.get.queryKey({
          input: entry.input,
        });

        seed(key, label(entry));
      }

      const rpc = trees[history.target.region];

      return (options) => select(rpc, history, options);
    },
    { collides: (history) => history.stored !== undefined }
  );

const limits =
  "RPC users.get with two structured namespaces, encoded numeric IDs and optional locales. Each colliding cache holds a single entry. Only matches reach the caller predicate, which may veto them.";

oracleProperty({
  ...checks("complete-input", histories(["raw", "prepared"])),
  owns: [
    "src/core/utility-tree.ts#matchLeafSegments",
    "src/core/utility-tree.ts#createLeafFilter",
  ],
  law: {
    statement:
      "For every raw or prepared input select only the same canonical input, including the absence of a locale.",
    authority: "ADR 0051 and Cache Filters, Filter RPC queries",
    limits,
  },
});

oracleProperty({
  ...checks("projected-input", histories(["projection"])),
  owns: ["src/core/query-filter.ts#createQueryFilter"],
  law: {
    statement:
      "For every ID projection match all its locales unless exact requires the complete key.",
    authority: "ADR 0028 and Cache Filters, Filter RPC queries",
    limits,
  },
});

oracleProperty({
  ...checks("namespace", collisions),
  owns: [
    "src/core/query-filter.ts#withExactKey",
    "src/core/key-layout.ts#utilityRootKey",
  ],
  law: {
    statement:
      "For every generated filter check the stored namespace even when custom hashes collide.",
    authority:
      "ADR 0059 and tests/core/query-filter.test.ts, checks the actual namespace",
    limits,
  },
});

oracleProperty({
  ...checks("scope-view", histories(["root-view", "branch-view"], westernId)),
  owns: ["src/core/branch-filter.ts#matcherFor"],
  work: { ratio: 1.01 },
  law: {
    statement:
      "Selecting a query view at the root or its branch matches all and only its own inputs. Repeating a filter reuses its view selection, with the latest caller predicate in effect.",
    authority:
      "ADR 0051 on selecting views without instantiating the tree and ADR 0059 on namespaces.",
    limits:
      "The branch and root for the western region see a cache containing both regions. A repeated selection with a veto must reuse the view matcher within a one percent work allowance.",
  },
});
