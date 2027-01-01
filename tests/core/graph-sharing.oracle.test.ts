import { oracleProperty } from "@tanstack/oracles";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";

import { DecodedRecord } from "../fixtures/decoded-record";
import { cacheTwice, unreadable } from "../fixtures/decoded-sharing";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import { asSubclass } from "../fixtures/sharing-oracle";

const graph = "linked-response";

interface Row {
  readonly station: { readonly id: number };
  readonly revision: number;
}

const paths = [
  "self",
  "list",
  "field",
  "hidden",
  "bytes",
  "large",
  "view",
  "some",
  "class",
  "map-key",
  "map-value",
  "set",
  "row-map",
  "row-set",
] as const;

type Path = (typeof paths)[number];

const link = {
  self: (row: Row) => row,
  list: (row: Row) => [row],
  field: (row: Row) => ({ value: row }),
  hidden: (row: Row) =>
    Object.defineProperty({ value: row }, "value", { enumerable: false }),
  bytes: (value: Row) => Object.assign(new Uint8Array([1]), { value }),
  large: (value: Row) => Object.assign(new Uint8Array(65_537), { value }),
  view: (value: Row) =>
    Object.assign(new DataView(new ArrayBuffer(2)), { value }),
  some: Option.some,
  class: (row: Row) => new DecodedRecord({ value: row }),
  "map-key": (row: Row) => new Map([[row, 1]]),
  "map-value": (row: Row) => new Map([[1, row]]),
  set: (row: Row) => new Set([row]),
  "row-map": (row: Row) => asSubclass(new Map([[1, row]])),
  "row-set": (row: Row) => asSubclass(new Set([row])),
};

const sample = (revision: number) => ({ station: { id: 9 }, revision });

const linkedRow = (
  revision: number,
  path: Path | undefined,
  count: () => void
) => {
  const row = new Proxy(sample(revision), {
    ownKeys(target) {
      count();

      return Reflect.ownKeys(target);
    },
  });

  return path === undefined
    ? row
    : Object.assign(row, { back: link[path](row) });
};

const resolve = (row: Row | { readonly back?: unknown }, path: Path) => {
  if (!("back" in row)) {
    throw new TypeError("Missing row link");
  }

  const { back } = row;
  let target: unknown = back;

  if (Array.isArray(back)) {
    const rows: readonly unknown[] = back;
    [target] = rows;
  } else if (back instanceof Map) {
    target = path === "map-key" ? back.keys().next().value : back.get(1);
  } else if (back instanceof Set) {
    target = back.values().next().value;
  } else if (path !== "self" && Predicate.isObject(back)) {
    target = back["value"];
  }

  if (!Predicate.isObject(target)) {
    throw new TypeError("Missing link target");
  }

  return target;
};

const revisions = [1, 2] as const;
const states = ["existing", "added", "previous"] as const;

const histories = paths.flatMap((path) =>
  states.flatMap((state) =>
    revisions.map((revision) => ({ path, state, revision }))
  )
);

type History = (typeof histories)[number];

const owns = [
  "src/core/decoded-sharing.ts#compareOnce",
  "src/core/decoded-sharing.ts#resolveLinks",
  "src/core/decoded-sharing.ts#visitLinks",
  "src/core/decoded-sharing.ts#selectValue",
  "src/core/decoded-sharing.ts#shareDecodedData",
  "src/core/decoded-sharing.ts#share",
  "src/core/decoded-sharing.ts#isSameValue",
];

oracleProperty({
  owns,
  law: {
    statement:
      "A link must keep its target, whether it points to the new row or its predecessor. Stop on a repeated row without unrolling the cycle. Leave the source response intact.",
    authority:
      "ADR 0067 only permits reusing data whose full state is known. The cyclic data regression in decoded-sharing.test.ts requires comparison to terminate.",
    limits:
      "One unchanged station, a constant or changing revision and fourteen paths back to the same row, present initially, added by the second write or still targeting the previous row. Allow two enumerations per row to compare and check links.",
  },
  histories: { enumerated: histories, states: [...paths, ...states] },
  label: ({ path, state, revision }) => [path, state, revision].join("-"),
  reached: ({ path, state }) => [path, state],
  ...effectChecks(
    graph,
    ({ revision, state }: History) => ({
      revision,
      connected: true,
      source: true,
      cycle: state !== "previous",
      bounded: true,
    }),
    ({ path, state, revision }: History) =>
      Effect.sync(() => {
        let reads = 0;

        const count = () => {
          reads += 1;
        };

        const old = linkedRow(1, state === "added" ? undefined : path, count);

        const incoming =
          state === "previous"
            ? { ...old, revision }
            : linkedRow(revision, path, count);

        reads = 0;

        const { data } = cacheTwice(old, incoming);

        if (!Predicate.isObject(data)) {
          throw new TypeError("Missing cached row");
        }

        const target = resolve(data, path);

        return {
          revision: data["revision"],
          connected: target === (state === "previous" ? old : data),
          source:
            resolve(incoming, path) === (state === "previous" ? old : incoming),
          cycle: target === data,
          bounded: reads <= 4,
        };
      })
  ),
  calibrations: [
    corruptObservation(graph, "self-existing-1", {
      name: "followed a cycle repeatedly",
      checkpoint: "bounded",
      value: false,
    }),
    corruptObservation(graph, "self-existing-2", {
      name: "copied a row without rewiring its link",
      checkpoint: "connected",
      value: false,
    }),
    corruptObservation(graph, "list-previous-1", {
      name: "introduced a cycle",
      checkpoint: "cycle",
      value: true,
    }),
    corruptObservation(graph, "map-value-added-1", {
      name: "changed the incoming link",
      checkpoint: "source",
      value: false,
    }),
  ],
});

const dag = "repeated-child";
const sources = ["shared", "different", "equal", "missing"] as const;

const pairs = sources.flatMap((source) =>
  revisions.map((revision) => ({ source, revision }))
);

type Pair = (typeof pairs)[number];

const siblings = (revision: number, source: Pair["source"]) => {
  const first = sample(revision);

  switch (source) {
    case "shared": {
      return [first, first];
    }

    case "different": {
      return [first, { station: { id: 12 }, revision }];
    }

    case "equal": {
      return [first, sample(revision)];
    }

    case "missing": {
      return [first];
    }

    default: {
      throw new Error("Unexpected sibling");
    }
  }
};

oracleProperty({
  owns,
  law: {
    statement:
      "Two positions filled from one incoming row refer to the same cached row after the write. An acyclic pair with one shared station can still reuse that station.",
    authority:
      "ADR 0067 and Share decoded values, Know what is compared. Reusing equal children cannot split a single input into two versions.",
    limits:
      "The first position is stable. The second initially points to a shared, equal or different row, or is absent.",
  },
  histories: { enumerated: pairs, states: sources },
  label: ({ source, revision }) => [source, revision].join("-"),
  reached: ({ source }) => [source],
  ...effectChecks(
    dag,
    ({ revision }: Pair) => ({ revision, linked: true, keptStation: true }),
    ({ source, revision }: Pair) =>
      Effect.sync(() => {
        const old = siblings(1, source);
        const incoming = siblings(revision, "shared");
        const { data } = cacheTwice(old, incoming);

        const pair: readonly unknown[] = Array.isArray(data) ? data : [];
        const [first, second] = pair;

        if (!Predicate.isObject(first)) {
          throw new TypeError("Missing cached pair");
        }

        return {
          revision: first["revision"],
          linked: pair.length === 2 && first === second,
          keptStation: first["station"] === old[0]?.station,
        };
      })
  ),
  calibrations: [
    corruptObservation(dag, "shared-2", {
      name: "duplicated a changed row",
      checkpoint: "linked",
      value: false,
    }),
    corruptObservation(dag, "different-1", {
      name: "missed a reusable station",
      checkpoint: "keptStation",
      value: false,
    }),
  ],
});

const mixed = "links-across-containers";
const orders = ["direct-first", "indirect-first"] as const;

const sameSource = [
  "fresh",
  "direct",
  "indirect",
  "stable",
  "split",
  "split-stable",
] as const;

const matrix = paths.flatMap((path) =>
  orders.flatMap((order) =>
    sameSource.map((identity) => ({ path, order, identity }))
  )
);

type Cross = (typeof matrix)[number];

const response = (
  { order }: Cross,
  row: Row,
  back: ReturnType<(typeof link)[Path]>
) => (order === "direct-first" ? { row, back } : { back, row });

const writePair = (history: Cross) => {
  const { identity, path } = history;
  const row = sample(1);
  const separate = identity === "split" || identity === "split-stable";
  const oldRow = separate || identity === "direct" ? row : sample(1);

  const oldBack = link[path](
    separate || identity === "indirect" || identity === "stable"
      ? row
      : sample(1)
  );

  const old = response(history, oldRow, oldBack);

  const incoming = response(
    history,
    separate ? sample(1) : row,
    identity === "stable" || identity === "split-stable"
      ? oldBack
      : link[path](separate ? sample(1) : row)
  );

  return cacheTwice(old, incoming);
};

oracleProperty({
  owns,
  law: {
    statement:
      "If a response references one row directly and through a collection or record, both paths must yield the same object. Separate objects must stay separate. A cached Map or Set must give the incoming membership answer.",
    authority:
      "ADR 0067 and the sharing guide. An equal value is safe to reuse only if the resulting response retains its content.",
    limits:
      "Fourteen paths in both field orders. Two equal rows become one or a single row splits into two. Vary which previous rows and wrappers appear again.",
  },
  histories: {
    enumerated: matrix,
    states: [...orders, ...paths, ...sameSource],
  },
  label: ({ path, order, identity }) => [path, order, identity].join("-"),
  reached: ({ path, order, identity }) => [path, order, identity],
  ...effectChecks(
    mixed,
    ({ identity }: Cross) => ({
      linked: identity !== "split" && identity !== "split-stable",
      direct: 1,
      indirect: 1,
    }),
    (history: Cross) =>
      Effect.sync(() => {
        const { data } = writePair(history);

        if (!Predicate.isObject(data)) {
          throw new TypeError("Missing linked response");
        }

        const { row } = data;
        const target = resolve(data, history.path);

        if (!Predicate.isObject(row)) {
          throw new TypeError("Missing linked row");
        }

        return {
          linked: row === target,
          direct: row["revision"],
          indirect: target["revision"],
        };
      })
  ),
  calibrations: [
    corruptObservation(mixed, "map-key-direct-first-split", {
      name: "kept an obsolete member",
      checkpoint: "linked",
      value: true,
    }),
    corruptObservation(mixed, "some-indirect-first-fresh", {
      name: "returned distinct identical rows",
      checkpoint: "linked",
      value: false,
    }),
  ],
});

const siblingsId = "separate-children";

const separate = [
  "class",
  "some",
  "map-key",
  "map-value",
  "set",
  "getter",
  "bytes",
] as const;

const branches = separate.map((kind) => ({ kind }));

type Branch = (typeof branches)[number];

const payload = ({ kind }: Branch, revision: number) => {
  const value = sample(revision);
  const stamp = new Date(9);

  if (kind === "getter") {
    return {
      stamp,
      body: Object.defineProperty({ value }, "opaque", unreadable),
    };
  }

  if (kind === "bytes") {
    return { stamp, body: new Uint8Array([revision]) };
  }

  return { stamp, body: link[kind](value) };
};

oracleProperty({
  owns,
  law: {
    statement:
      "A changed collection or class keeps its incoming value as a whole. A matching sibling date keeps the old reference even if a nested field compared equal before the difference.",
    authority:
      "ADR 0067 and the decoded report regression in decoded-sharing.test.ts.",
    limits:
      "A date and one changing sibling, including several types with a stable station followed by a new revision.",
  },
  histories: { enumerated: branches, states: separate },
  label: ({ kind }) => kind,
  reached: ({ kind }) => [kind],
  ...effectChecks(
    siblingsId,
    () => ({ stamp: true, body: true }),
    (history: Branch) =>
      Effect.sync(() => {
        const old = payload(history, 1);
        const incoming = payload(history, 2);
        const { data } = cacheTwice(old, incoming);

        if (!Predicate.isObject(data)) {
          throw new TypeError("Missing cached payload");
        }

        return {
          stamp: data["stamp"] === old.stamp,
          body: data["body"] === incoming.body,
        };
      })
  ),
  calibrations: [
    corruptObservation(siblingsId, "some", {
      name: "replaced an unaffected date",
      checkpoint: "stamp",
      value: false,
    }),
  ],
});
