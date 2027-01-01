import { oracleProperty } from "@tanstack/oracles";

import { sparseArray, TaggedList } from "../fixtures/decoded-sharing";
import { corruptObservation } from "../fixtures/oracle-checkpoints";
import { byPlacement, referenceChecks } from "../fixtures/sharing-oracle";

const id = "array-state";
const revisionKey = Symbol("revision");

const arrays = {
  dense: () => [1],
  empty: () => [],
  symbol: (value: number) => Object.assign([1], { [revisionKey]: value }),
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

const histories = byPlacement(kinds);

oracleProperty({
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
  ...referenceChecks<(typeof histories)[number]>(
    id,
    ({ kind }) => kind === "dense" || kind === "empty",
    ({ kind }, revision) => arrays[kind](revision)
  ),
  calibrations: [
    corruptObservation(id, "empty", {
      name: "discard an equal list",
      checkpoint: "reference",
      value: false,
    }),
  ],
});
