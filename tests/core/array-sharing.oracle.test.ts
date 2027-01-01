import { oracleProperty } from "@tanstack/oracles";

import { sparseArray } from "../fixtures/array-values";
import { TaggedList } from "../fixtures/decoded-sharing";
import { corruptObservation } from "../fixtures/oracle-checkpoints";
import { placedChecks } from "../fixtures/sharing-oracle";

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

oracleProperty({
  owns: [
    "src/core/container-sharing.ts#isDenseArray",
    "src/core/container-sharing.ts#plainKeys",
    "src/core/container-sharing.ts#shareContainer",
    "src/core/decoded-sharing.ts#sameData",
  ],
  law: {
    statement:
      "For every equal dense list reuse the cached reference. For every changed own property or private tag replace the list and its enclosing Set.",
    authority:
      "Share Decoded Values, Know what is compared, and tests/core/decoded-sharing.test.ts for array subclasses.",
    limits:
      "Two writes to a generated RPC query, directly or inside a Set. Extra properties vary independently of the indexed values.",
  },
  ...placedChecks(id, kinds, ["dense", "empty"], arrays),
  calibrations: [
    corruptObservation(id, "empty", {
      name: "discard an equal list",
      checkpoint: "reference",
      value: false,
    }),
  ],
});
