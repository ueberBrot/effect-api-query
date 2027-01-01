import { oracleProperty } from "@tanstack/oracles";
import * as Option from "effect/Option";

import { opaqueChild, unreadable } from "../fixtures/decoded-sharing";
import { corruptObservation } from "../fixtures/oracle-checkpoints";
import { referenceChecks } from "../fixtures/sharing-oracle";

const id = "bounded-sharing";

const within = 501;
const levels = [1, 10, within - 1, within, within + 1, 2000];
const kinds = ["record", "option"] as const;

const histories = kinds.flatMap((kind) =>
  levels.map((depth) => ({ kind, depth, nested: false }))
);

type History = (typeof histories)[number];

const nest = ({ kind, depth }: History) => {
  let value: object = kind === "record" ? { value: 1 } : Option.some(1);

  for (let i = 1; i < depth; i += 1) {
    value = kind === "record" ? { value } : Option.some(value);
  }

  return value;
};

oracleProperty({
  owns: [
    "src/core/decoded-sharing.ts#compareOnce",
    "src/core/decoded-sharing.ts#shareDecodedData",
  ],
  law: {
    statement:
      "An equal chain within the comparison budget keeps its root. Stop on deeper chains and take the incoming value without overflowing the stack.",
    authority:
      "ADR 0067 and Share Decoded Values, Know what is compared. The comparison budget covers the root and 500 further levels.",
    limits:
      "Linear chains of ordinary records and Options up to 2,000 nodes. The budget is measured in inspected object levels.",
  },
  histories: { enumerated: histories, states: kinds },
  label: ({ kind, depth }) => [kind, depth].join("-"),
  reached: ({ kind }) => [kind],
  ...referenceChecks(id, ({ depth }: History) => depth <= within, nest),
  calibrations: [
    corruptObservation(id, "option-501", {
      name: "discarded the last comparable layer",
      checkpoint: "reference",
      value: false,
    }),
    corruptObservation(id, "record-2000", {
      name: "traversed an unbounded record",
      checkpoint: "reference",
      value: true,
    }),
  ],
});

const opaque = "opaque-branches";

const additions = {
  null: () => null,
  large: () => new Uint8Array(65_537),
  int: () => new Uint16Array([1, 2]),
  accessor: () =>
    Object.defineProperty(new Uint8Array(0), "length", unreadable),
  opaque: () => opaqueChild,
  nested: () => ({ value: opaqueChild }),
};

const variants = [
  "null",
  "large",
  "int",
  "accessor",
  "opaque",
  "nested",
] as const;

const branches = variants.map((kind) => ({ kind, nested: false }));

type Branch = (typeof branches)[number];

const extend = ({ kind }: Branch, n: 1 | 2) => {
  const stamp = new Date(11);

  if (n === 1) {
    return { stamp };
  }

  const value = additions[kind]();

  return value === null ? null : { stamp, value };
};

oracleProperty({
  owns: [
    "src/core/decoded-sharing.ts#shareDecodedData",
    "src/core/decoded-sharing.ts#resolveLinks",
    "src/core/decoded-sharing.ts#visitLinks",
    "src/core/decoded-sharing.ts#share",
    "src/core/decoded-sharing.ts#visit",
  ],
  law: {
    statement:
      "Publish null directly. If the cache cannot check the links inside a new branch safely, keep the entire incoming response.",
    authority: "ADR 0067 and Share Decoded Values, Know what is compared.",
    limits:
      "A matching date beside an added oversized or opaque view, or an inaccessible record directly or one field deeper. The old date would otherwise be reusable.",
  },
  histories: { enumerated: branches, states: variants },
  label: ({ kind }) => kind,
  reached: ({ kind }) => [kind],
  ...referenceChecks(opaque, () => false, extend),
  calibrations: [
    corruptObservation(opaque, "large", {
      name: "kept part of an uninspected response",
      checkpoint: "incoming",
      value: false,
    }),
  ],
});
