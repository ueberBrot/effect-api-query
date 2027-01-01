import { oracleProperty } from "@tanstack/oracles";

import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import {
  CacheAction,
  CacheSide,
  expectedCache,
  observeCache,
} from "../fixtures/query-effects-cache";
import type { CacheHistory } from "../fixtures/query-effects-cache";

const id = "query-effects-cache";

const changes = CacheSide.literals.flatMap((side) =>
  CacheAction.literals.flatMap((action) => {
    const first = { side, id: 1, action, amount: -3 } as const;
    const initial = { ...first, action: "native", amount: 8 } as const;

    return [
      [first],
      [
        initial,
        { ...first, id: 2, action: "put", amount: 1 },
        {
          ...initial,
          side: side === "server" ? "browser" : "server",
          amount: 9,
        },
        { ...first, action: "stale" },
        first,
        { ...first, action: "add", amount: 0 },
      ],
    ] satisfies (typeof CacheHistory.Type)[];
  })
);

const label = (steps: typeof CacheHistory.Type) =>
  steps.map(({ side, action }) => [side, action].join("-")).join("_");

oracleProperty({
  owns: [
    "src/core/query-effects.ts#queryEffects",
    "src/core/query-effects.ts#attempt",
    "src/core/query-effects.ts#wait",
    "src/core/query-effects.ts#wrapError",
    "src/core/query-effects.ts#setData",
    "src/core/query-effects.ts#getData",
    "src/core/query-effects.ts#getState",
    "src/core/query-effects.ts#remove",
    "src/core/query-effects.ts#invalidate",
    "src/core/query-effects.ts#reset",
  ],
  law: {
    statement:
      "Cache effects run against the supplied QueryClient and read the same entries as native operations. Each actual write advances its count and timestamp and makes data fresh. A skipped or failed update changes nothing. A failed updater or filter retains the exact cause. Invalidation, reset and removal affect only matching keys.",
    authority: "ADR 0052 and the QueryClient operations guide.",
    limits:
      "Two independent caches with two inactive keys each, exact and prefix filters, fixed write times and no network activity. Reset restores a pending entry. Removal leaves no entry.",
  },
  histories: {
    enumerated: changes,
    states: [...CacheAction.literals, ...CacheSide.literals],
  },
  label,
  reached: (steps) => [
    ...new Set(steps.flatMap(({ action, side }) => [action, side])),
  ],
  ...effectChecks(id, expectedCache, observeCache),
  calibrations: [
    corruptObservation(id, "server-throw", {
      name: "ignored a failed updater",
      checkpoint: "returned",
      value: [0],
    }),
    corruptObservation(id, "browser-skip", {
      name: "created an empty entry for a skipped update",
      checkpoint: "history",
      value: [[null, null, { status: "pending" }, null]],
    }),
  ],
});
