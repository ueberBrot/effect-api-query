import { differs, oracleProperty, pass } from "@tanstack/oracles";
import type { Observation } from "@tanstack/oracles";
import { QueryClient } from "@tanstack/query-core";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

import { createRpcQueryUtils } from "#effect-api-query";
import { createQueryFilter, prepareInput } from "#effect-api-query/advanced";

import { makeUnusedRpcClient } from "../fixtures/effect-rpc";
import { makeCollidingQueryClient } from "../fixtures/query-cache";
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
  | "branch"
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

const collisions = histories(
  ["raw", "projection", "root", "branch", "leaf", "view"],
  [{ region: "west", input: { id: 1 } }]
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
  { target: { input }, selection, exact }: History,
  predicate?: () => boolean
) => {
  const leaf = rpc.users.get;
  const options = predicate ? { exact, predicate } : { exact };

  return {
    root: () => rpc.queryFilter(options),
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

const driver = (
  history: History,
  observe: (name: string, value: string[] | number[] | string) => void
) => {
  const client =
    history.stored === undefined
      ? new QueryClient()
      : makeCollidingQueryClient();

  try {
    const trees = { west: tree("west"), east: tree("east") };

    for (const entry of candidates(history)) {
      const key = trees[entry.region].users.get.queryKey({
        input: entry.input,
      });

      client.setQueryData(key, label(entry));
    }

    const rpc = trees[history.target.region];
    observe(
      "matches",
      client
        .getQueriesData(select(rpc, history))
        .map(([, data]) => String(data))
    );
    let calls = 0;

    const veto = select(rpc, history, () => {
      calls += 1;

      return false;
    });

    const remaining = client.getQueriesData(veto).length;
    observe("veto", [calls, remaining]);
  } catch (error) {
    observe("error", String(error));
  } finally {
    client.clear();
  }
};

const checks = (id: string, enumerated: History[]) => ({
  id,
  model,
  driver,
  histories: { enumerated, states: ["exact", "prefix"] },
  label: (history: History) => JSON.stringify(history),
  reached: ({ exact }: History) => [exact ? "exact" : "prefix"],
  check: (_: History, trace: readonly Observation[], expected: string[]) =>
    differs("matches", id, trace, [
      { checkpoint: "matches", value: expected },
      { checkpoint: "veto", value: [expected.length, 0] },
    ]) ?? pass,
  calibrations: [
    {
      name: "foreign entry",
      law: id,
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "matches", value: ["foreign"] }],
    },
  ],
});

const limits =
  "RPC users.get with two structured namespaces, encoded numeric IDs and optional locales. Each colliding cache holds a single entry. Only matches reach the caller predicate, which may veto them.";

oracleProperty({
  ...checks("complete-input", histories(["raw", "prepared"])),
  owns: ["src/core/utility-tree.ts#matchLeafSegments"],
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
