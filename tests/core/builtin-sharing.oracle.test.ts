import { oracleProperty } from "@tanstack/oracles";

import { corruptObservation } from "../fixtures/oracle-checkpoints";
import { byPlacement, referenceChecks } from "../fixtures/sharing-oracle";

const id = "built-in-state";
const types = ["date", "url", "bytes", "map", "set"] as const;

const native = {
  date: (n: number) => new Date(n),
  url: (n: number) => new URL(`https://example.com/${n}`),
  bytes: (n: number) => new Uint8Array([1, n]),
  map: (n: number) =>
    new Map([
      ["one", 1],
      ["two", n],
    ]),
  set: (n: number) => new Set([0, n]),
};

const access = {
  date: "getTime",
  url: "href",
  bytes: "length",
  map: "size",
  set: "size",
};

const states = [
  "same",
  "changed",
  "own",
  "hidden",
  "symbol",
  "added",
  "removed",
  "getter",
  "previous-getter",
  "subclass",
] as const;

const histories = byPlacement(types).flatMap((entry) =>
  states.map((state) => ({ ...entry, state }))
);

type History = (typeof histories)[number];

const revision = Symbol("revision");

const response = ({ kind, state }: History, n: 1 | 2) => {
  const item = native[kind](state === "changed" ? n : 1);

  switch (state) {
    case "same":
    case "changed": {
      return item;
    }

    case "own": {
      return Object.assign(item, { revision: n });
    }

    case "hidden": {
      return Object.defineProperty(item, "revision", { value: n });
    }

    case "symbol": {
      return Object.assign(item, { [revision]: n });
    }

    case "added":
    case "removed": {
      return (state === "added") === (n === 2)
        ? Object.assign(item, { revision: n })
        : item;
    }

    case "subclass": {
      if (n === 2) {
        const prototype = {};
        Object.setPrototypeOf(prototype, Reflect.getPrototypeOf(item));

        Object.setPrototypeOf(item, prototype);
      }

      return item;
    }

    case "previous-getter":
    case "getter": {
      return (state === "getter") === (n === 1)
        ? item
        : Object.defineProperty(item, access[kind], {
            get: () => {
              throw new Error("read an application accessor");
            },
          });
    }

    default: {
      throw new Error("Unexpected state");
    }
  }
};

oracleProperty({
  owns: [
    "src/core/decoded-sharing.ts#sameBuiltIn",
    "src/core/decoded-sharing.ts#isExactly",
    "src/core/decoded-sharing.ts#hasExtraFields",
    "src/core/decoded-sharing.ts#sameBytes",
    "src/core/decoded-sharing.ts#haveSameItems",
  ],
  law: {
    statement:
      "Keep an ordinary built-in value when its content is equal. Never reuse a value or its enclosing Set if a field was added, removed or changed. Do not read an application accessor that shadows native state.",
    authority: "ADR 0067 and Share decoded values, Know what is compared.",
    limits:
      "Two writes to a generated query. Dates, URLs, bytes, maps and sets with an extra string or symbol property or a shadowed native member.",
  },
  histories: {
    enumerated: histories,
    states: [...types, ...states, "nested", "root"],
  },
  label: ({ kind, state, nested }) =>
    [kind, state, nested ? "nested" : "root"].join("-"),
  reached: ({ kind, state, nested }) => [
    kind,
    state,
    nested ? "nested" : "root",
  ],
  ...referenceChecks(id, ({ state }: History) => state === "same", response),
  calibrations: [
    corruptObservation(id, "url-symbol-root", {
      name: "kept an old symbol field",
      checkpoint: "reference",
      value: true,
    }),
    corruptObservation(id, "bytes-added-nested", {
      name: "discarded the incoming byte label",
      checkpoint: "incoming",
      value: false,
    }),
    corruptObservation(id, "date-same-nested", {
      name: "dropped a matching date",
      checkpoint: "reference",
      value: false,
    }),
  ],
});

const bytesId = "byte-views";

const deltas = [-1, 0, 1] as const;

const transfers = ["none", "before", "after"] as const;

const bytes = [0, 3, 65_536, 65_537].flatMap((length) =>
  deltas.flatMap((delta) =>
    length + delta < 0
      ? []
      : transfers.flatMap((transfer) =>
          transfer === "none" || (length === 0 && delta === 0)
            ? [{ length, delta, transfer, nested: false }]
            : []
        )
  )
);

type Bytes = (typeof bytes)[number];

const byteView = ({ length, delta, transfer }: Bytes, n: 1 | 2) => {
  const data =
    n === 1
      ? new Uint8Array(length)
      : new Uint8Array(length + delta + 1).subarray(1);

  if (transfer === (n === 1 ? "before" : "after")) {
    structuredClone(data.buffer, { transfer: [data.buffer] });
  }

  return data;
};

oracleProperty({
  owns: [
    "src/core/decoded-sharing.ts#readableBytes",
    "src/core/decoded-sharing.ts#sameBytes",
    "src/core/decoded-sharing.ts#hasExtraFields",
  ],
  law: {
    statement:
      "Byte views compare their visible content regardless of offset. A transferred buffer, extra fields or more than 64 KiB of bytes prevent reuse.",
    authority: "ADR 0067 and Share decoded values, Know what is compared.",
    limits:
      "Equal visible bytes at offsets zero and one, with length changes on either side of the comparison budget.",
  },
  histories: {
    enumerated: bytes,
    states: [...deltas.map(String), ...transfers],
  },
  label: ({ length, delta, transfer }) => [length, delta, transfer].join("/"),
  reached: ({ delta, transfer }) => [String(delta), transfer],
  ...referenceChecks(
    bytesId,
    ({ length, delta, transfer }: Bytes) =>
      transfer === "none" && length <= 64 * 1024 && delta === 0,
    byteView
  ),
  calibrations: [
    corruptObservation(bytesId, "3/0/none", {
      name: "compared backing buffers",
      checkpoint: "reference",
      value: false,
    }),
    corruptObservation(bytesId, "65537/0/none", {
      name: "kept an uninspected view",
      checkpoint: "reference",
      value: true,
    }),
  ],
});
