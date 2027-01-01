import { oracleProperty } from "@tanstack/oracles";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

import { cacheTwice, unreadable } from "../fixtures/decoded-sharing";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import { withPrototype } from "../fixtures/sharing-oracle";

const id = "container-children";
const kinds = ["array", "record", "dictionary"] as const;

const keys = [
  "__proto__",
  "label",
  "toString",
  "constructor",
  "hasOwnProperty",
];

const values = [
  [],
  [1],
  [1, 2],
  [2, 1],
  [1, 2, 3],
  [1, 8, 3],
  [9, 2, 4],
  [1, 2, 3, 4, 5],
  [1, 2, 3, 4, 6],
] as const;

const histories = kinds.flatMap((kind) =>
  values.flatMap((previous) =>
    values.map((incoming) => ({ kind, previous, incoming }))
  )
);

type History = (typeof histories)[number];

const names = (kind: History["kind"], rows: readonly number[]) =>
  kind === "array"
    ? rows.map((_, index) => String(index))
    : keys.slice(0, rows.length);

const model = ({ kind, previous, incoming }: History) => {
  const children = incoming.map((n, i) => (n === previous[i] ? "old" : "new"));

  const allEqual =
    incoming.length === previous.length &&
    children.every((child) => child === "old");

  const changed = children.includes("old") ? "mixed" : "new";
  const root = allEqual ? "old" : changed;

  return { root, children, keys: names(kind, incoming), ordinary: true, kind };
};

const source = (kind: History["kind"], rows: readonly number[]) => {
  const records = rows.map((n) => ({ n }));

  if (kind === "array") {
    return records;
  }

  const value = Object.fromEntries(
    keys.slice(0, rows.length).map((key, i) => [key, records[i]])
  );

  return kind === "dictionary" ? withPrototype(value, null) : value;
};

const origin = <Value>(result: Value, previous: Value, incoming: Value) => {
  if (result === previous) {
    return "old";
  }

  return result === incoming ? "new" : "mixed";
};

const observe = ({ kind, previous, incoming }: History, at?: number) =>
  Effect.sync(() => {
    const left = source(kind, previous);
    const right = source(kind, incoming);
    const first = Object.values(left);
    const second = Object.values(right);

    if (at !== undefined) {
      const key = Object.keys(left).at(at);

      if (key === undefined) {
        throw new Error("Missing sample field");
      }

      Object.defineProperty(left, key, unreadable);
    }

    const { data } = cacheTwice(left, right);

    if (!Predicate.isObjectOrArray(data)) {
      throw new Error("Missing container");
    }

    const children = Object.values(data).map((item, index) =>
      origin(item, first[index], second[index])
    );

    const root = origin(data, left, right);

    const record =
      Object.getPrototypeOf(data) === null ? "dictionary" : "record";

    const ordinary = Object.keys(data).every((key) => {
      const d = Object.getOwnPropertyDescriptor(data, key);

      return d?.configurable === true && d.writable === true;
    });

    return {
      root,
      children,
      keys: Object.keys(data),
      ordinary,
      kind: Array.isArray(data) ? "array" : record,
    };
  });

oracleProperty({
  owns: [
    "src/core/container-sharing.ts#shareContainer",
    "src/core/container-sharing.ts#copyPrefix",
    "src/core/decoded-sharing.ts#share",
  ],
  law: {
    statement:
      "Across two writes keep each equal child at its original position. Keep the old root when every entry matches and the incoming one when none can be shared. A mixed result keeps all incoming keys and its prototype.",
    authority:
      "ADR 0067 and Share decoded values, Know what is compared. Query data follows positions and retains unchanged references.",
    limits:
      "Nine response shapes in both directions. Dense lists, plain records and null-prototype dictionaries include fields with the names of Object prototype members.",
  },
  histories: { enumerated: histories, states: kinds },
  label: ({ kind, previous, incoming }) =>
    [kind, previous.join(""), incoming.join("")].join("-"),
  reached: ({ kind }) => [kind],
  ...effectChecks(id, model, observe),
  calibrations: [
    corruptObservation(id, "record-123-183", {
      name: "hid the own prototype key",
      checkpoint: "keys",
      value: ["label", "toString"],
    }),
    corruptObservation(id, "array-123-924", {
      name: "lost the middle record",
      checkpoint: "children",
      value: ["new", "new", "new"],
    }),
  ],
});

const seededId = "container-old-getter";
const positions = [0, 1, 2] as const;
const seeds = kinds.flatMap((kind) => positions.map((at) => ({ kind, at })));

type Seed = (typeof seeds)[number];

oracleProperty({
  owns: [
    "src/core/container-sharing.ts#ownDataProperty",
    "src/core/container-sharing.ts#shareContainer",
    "src/core/container-sharing.ts#copyPrefix",
  ],
  law: {
    statement:
      "If a cached entry is an accessor and the next response contains plain data, replace the affected entry and keep equal siblings. Never call the cached getter.",
    authority:
      "ADR 0067 requires sharing unchanged children. tests/http/metadata-options.test.ts covers manually seeded status accessors.",
    limits:
      "Three children, one old getter at each possible position, two query writes in each kind of container.",
  },
  histories: { enumerated: seeds, states: kinds },
  label: ({ kind, at }) => [kind, at].join("-"),
  reached: ({ kind }) => [kind],
  ...effectChecks(
    seededId,
    ({ at }: Seed) => ({
      children: positions.map((i) => (i === at ? "new" : "old")),
    }),
    ({ kind, at }: Seed) =>
      observe({ kind, previous: values[4], incoming: values[4] }, at).pipe(
        Effect.map(({ children }) => ({ children }))
      )
  ),
  calibrations: [
    corruptObservation(seededId, "record-1", {
      name: "lost both unchanged siblings",
      checkpoint: "children",
      value: ["new", "new", "new"],
    }),
  ],
});
