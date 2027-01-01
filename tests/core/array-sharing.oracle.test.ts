import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { QueryClient } from "@tanstack/query-core";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

import { createRpcQueryUtils } from "#effect-api-query";

import { makeUnusedRpcClient } from "../fixtures/effect-rpc";
import { sparseArray, TaggedList } from "../fixtures/tagged-list";

const revision = Symbol("revision");
const group = RpcGroup.make(Rpc.make("list", { success: Schema.Unknown }));

const { list } = createRpcQueryUtils(group, {
  client: makeUnusedRpcClient(group),
});

const arrays = {
  dense: () => [1],
  empty: () => [],
  symbol: (value: number) => Object.assign([1], { [revision]: value }),
  hidden: (value: number) => Object.defineProperty([], "revision", { value }),
  subclass: (value: number) => new TaggedList(String(value)),
  hole: (value: number) => (value === 1 ? sparseArray() : [undefined, 1]),
  sparse: (value: number) => Object.assign(sparseArray(), { revision: value }),
};

const kinds = [
  "empty",
  "dense",
  "symbol",
  "hidden",
  "subclass",
  "sparse",
  "hole",
] as const;

const histories = kinds.flatMap((kind) =>
  [false, true].map((nested) => ({ kind, nested }))
);

oracleProperty({
  id: "array-state",
  owns: ["src/core/container-sharing.ts#isDenseArray"],
  law: {
    statement:
      "For every equal dense list reuse the cached reference. For every changed own property or private tag replace the list and its enclosing Set.",
    authority:
      "Share Decoded Values, Know what is compared, and tests/core/decoded-sharing.test.ts for array subclasses.",
    limits:
      "Two writes to a generated RPC query, directly or inside a Set. Extra properties vary independently of the indexed values.",
  },
  histories: { enumerated: histories, states: kinds },
  label: ({ kind, nested }) => (nested ? `set-${kind}` : kind),
  reached: ({ kind }) => [kind],
  model: ({ kind }) => kind === "dense" || kind === "empty",
  driver: ({ kind, nested }, observe) => {
    const client = new QueryClient();
    const query = client.getQueryCache().build(client, list.queryOptions());

    const response = (value: number) => {
      const items = arrays[kind](value);

      return nested ? new Set([items]) : items;
    };

    try {
      const previous = response(1);
      const incoming = response(2);
      query.setData(previous);
      query.setData(incoming);
      observe("reference", query.state.data === previous);
      observe("incoming", query.state.data === incoming);
    } catch (error) {
      observe("error", String(error));
    } finally {
      client.clear();
    }
  },
  check: (_, trace, reused) =>
    differs("reference", "array-state", trace, [
      { checkpoint: "reference", value: reused },
      { checkpoint: "incoming", value: !reused },
    ]) ?? pass,
  calibrations: [
    {
      name: "discard an equal list",
      law: "array-state",
      history: { enumerated: 0 },
      corrupt: () => [
        { checkpoint: "reference", value: false },
        { checkpoint: "incoming", value: true },
      ],
    },
  ],
});
