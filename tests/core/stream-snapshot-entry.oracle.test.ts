import { setImmediate } from "node:timers/promises";

import { oracleProperty } from "@tanstack/oracles";
import { noop, onlineManager, skipToken } from "@tanstack/query-core";
import * as Effect from "effect/Effect";

import { fetchStreamSnapshot } from "#effect-api-query/advanced";

import { captureFailure, invalidTimeouts } from "../fixtures/async";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import {
  makeQueryClient,
  prefixedHash,
  startSharedFetch,
  observeIdleEntry,
} from "../fixtures/query-cache";
import {
  acquisitionFailure,
  observeAcquisition,
  makePreviouslyHashedClient,
  changeHashing,
} from "../fixtures/stream-snapshot";
import type { Acquisition } from "../fixtures/stream-snapshot";

const controls = "snapshot-controls";

const invalidDeadlines = [
  ...invalidTimeouts,
  { name: "infinite", value: Number.POSITIVE_INFINITY },
  { name: "zero", value: 0 },
];

const overrides = [
  { name: "hash", field: "queryHash", value: "override" },
  {
    name: "hash-function",
    field: "queryKeyHashFn",
    value: prefixedHash("override"),
  },
  { name: "undefined-hash", field: "queryHash", value: undefined },
  { name: "undefined-function", field: "queryKeyHashFn", value: undefined },
  { name: "not-callable", field: "queryFn", value: skipToken },
  { name: "missing", field: "queryFn", value: undefined },
];

const inputs = [
  ...invalidDeadlines.map(({ name, value }) => ({
    name,
    value,
    field: "timeoutMs",
    expected: "RangeError",
  })),
  ...overrides.map((option) => ({ ...option, expected: "TypeError" })),
  { name: "minimum", field: "timeoutMs", value: 1, expected: "value" },
  {
    name: "maximum",
    field: "timeoutMs",
    value: 2_147_483_647,
    expected: "value",
  },
  {
    name: "aborted",
    field: "signal",
    value: AbortSignal.abort(new Error("before")),
    expected: "abort",
  },
];

const controlCases = inputs.map(({ name, expected }) => ({ name, expected }));

const inspectControls = ({ name }: (typeof controlCases)[number]) =>
  Effect.gen(function* inspect() {
    const client = yield* makeQueryClient();
    const input = inputs.find((entry) => entry.name === name);

    if (!input) {
      throw new Error("Unknown input");
    }

    const { field, value } = input;
    const config = { timeoutMs: 100 };
    let calls = 0;

    const query = {
      queryKey: ["snapshot-input"],
      queryFn: () => {
        calls += 1;

        return "value";
      },
    };

    Reflect.set(
      field === "signal" || field === "timeoutMs" ? config : query,
      field,
      value
    );

    const result = yield* Effect.promise(
      async () =>
        await captureFailure(fetchStreamSnapshot(client, query, config))
    );

    const error =
      value instanceof AbortSignal && value.reason === result
        ? "abort"
        : String(result);

    return {
      outcome:
        result instanceof TypeError || result instanceof RangeError
          ? result.name
          : error,
      calls,
      entries: client.getQueryCache().getAll().length,
    };
  });

oracleProperty({
  owns: [
    "src/core/stream-snapshot.ts#validateSnapshotControls",
    "src/core/stream-snapshot.ts#fetchStreamSnapshot",
  ],
  law: {
    statement:
      "Validate the callable query, inherited hashing and the finite positive timer range before acquiring work. A pre-aborted caller receives the exact reason without adding a cache entry.",
    authority:
      "Stream snapshots guide and the fetchStreamSnapshot controls reference.",
    limits:
      "Exercise JavaScript callers, including own properties set to undefined. Legal boundary values execute a synchronous query.",
  },
  histories: {
    enumerated: controlCases,
    states: ["RangeError", "TypeError", "value", "abort"],
  },
  label: ({ name }) => name,
  reached: ({ expected }) => [expected],
  ...effectChecks(
    controls,
    ({ expected }: (typeof controlCases)[number]) => ({
      outcome: expected,
      calls: expected === "value" ? 1 : 0,
      entries: expected === "value" ? 1 : 0,
    }),
    inspectControls
  ),
  calibrations: [
    corruptObservation(controls, "aborted", {
      name: "started an aborted fetch",
      checkpoint: "calls",
      value: 1,
    }),
    corruptObservation(controls, "maximum", {
      name: "excluded the timer ceiling",
      checkpoint: "outcome",
      value: "RangeError",
    }),
  ],
});

const admission = "snapshot-cache-admission";
const modes = ["fresh", "cached"] as const;

const entryStates = [
  "missing",
  "initial",
  "ready",
  "failed",
  "invalidated",
  "observed",
  "observed-empty",
  "fetching",
  "paused",
] as const;

const entries = entryStates.flatMap((entry) =>
  modes.map((mode) => ({ entry, mode }))
);

type Entry = (typeof entries)[number];

const expectedEntry = ({ entry, mode }: Entry) => {
  const busy = ["observed", "observed-empty", "fetching", "paused"].includes(
    entry
  );

  const successful = ![
    "missing",
    "initial",
    "failed",
    "observed-empty",
  ].includes(entry);

  const hit = mode === "cached" && successful;
  const start = !busy && !hit;
  const data = entry === "observed-empty" ? undefined : 9;
  const untouched = hit ? data : "busy";

  return {
    result: start ? 1 : untouched,
    attempts: start ? 1 : 0,
    data: start ? 1 : data,
    invalidated: hit && entry === "invalidated",
    foreignAborted: false,
    invalidations: start && entry === "ready" ? 1 : 0,
  };
};

const inspectEntry = ({ entry, mode }: Entry) =>
  Effect.gen(function* inspect() {
    const client = yield* makeQueryClient();
    const cache = client.getQueryCache();
    const queryKey = ["snapshot-admission"];
    const online = onlineManager.isOnline();
    let foreign: ReturnType<typeof startSharedFetch> | undefined;
    let unobserve: () => void = noop;

    return yield* Effect.promise(async () => {
      if (!["missing", "initial", "observed-empty"].includes(entry)) {
        client.setQueryData(queryKey, 9);
      }

      if (entry === "failed") {
        await captureFailure(
          client.query({
            queryKey,
            queryFn: () => {
              throw new Error("failed refetch");
            },
          })
        );
      }

      if (entry === "invalidated") {
        await client.invalidateQueries({ queryKey, refetchType: "none" });
      }

      if (entry === "observed" || entry === "observed-empty") {
        unobserve = observeIdleEntry(client, queryKey);
      }

      if (entry === "paused") {
        onlineManager.setOnline(false);
      }

      try {
        if (entry === "fetching" || entry === "paused") {
          foreign = startSharedFetch(client, queryKey);
        }

        let attempts = 0;
        let invalidations = 0;

        const stop = cache.subscribe((event) => {
          if (event.type === "updated" && event.action.type === "invalidate") {
            invalidations += 1;
          }
        });

        try {
          const pending = captureFailure(
            fetchStreamSnapshot(
              client,
              {
                queryKey,
                queryFn: () => {
                  attempts += 1;

                  return 1;
                },
                staleTime: "static",
                ...(entry === "initial" && {
                  initialData: 9,
                  initialDataUpdatedAt: Date.now() + 10_000,
                }),
              },
              { mode }
            )
          );

          const result = await Promise.race([pending, setImmediate("pending")]);
          const state = client.getQueryState<number>(queryKey);

          return {
            result:
              result instanceof Error ? acquisitionFailure(result) : result,
            attempts,
            data: state?.data,
            invalidated: state?.isInvalidated,
            foreignAborted: foreign?.cancelled() ?? false,
            invalidations,
          };
        } finally {
          stop();
        }
      } finally {
        unobserve();
        foreign?.complete();

        if (entry === "paused") {
          onlineManager.setOnline(online);
        }

        await client.cancelQueries();
        await foreign?.running;
      }
    });
  });

oracleProperty({
  owns: [
    "src/core/stream-snapshot.ts#assertIdle",
    "src/core/stream-snapshot.ts#fetchStreamSnapshot",
    "src/core/stream-snapshot.ts#readCached",
  ],
  law: {
    statement:
      "Only cached mode may read a successful entry without acquiring the key. A fresh snapshot requires an idle, unobserved query and starts even over static or initial data. A failed refetch leaves data but does not constitute a cache hit.",
    authority:
      "The stream snapshots guide on exclusive ownership, cached reads and initial data.",
    limits:
      "One key with a real Query Core observer, fetch or paused attempt. Cover missing entries, future-dated initial data and invalidated success.",
  },
  histories: { enumerated: entries, states: [...modes, ...entryStates] },
  label: ({ mode, entry }) => [mode, entry].join("-"),
  reached: ({ mode, entry }) => [mode, entry],
  ...effectChecks(admission, expectedEntry, inspectEntry),
  calibrations: [
    corruptObservation(admission, "cached-fetching", {
      name: "cancelled a shared fetch",
      checkpoint: "foreignAborted",
      value: true,
    }),
    corruptObservation(admission, "fresh-initial", {
      name: "returned the initial value",
      checkpoint: "result",
      value: 9,
    }),
  ],
});

const ownership = "snapshot-acquisition";

const interruptions: Acquisition[] = [
  ...(["abort", "observe", "fetch"] as const).flatMap((action) =>
    [false, true].map((seeded) => ({ action, seeded }))
  ),
  { action: "remove", seeded: false },
];

const interruptionStates = ({ action, seeded }: Acquisition) => [
  action,
  seeded ? "invalidation" : "creation",
];

oracleProperty({
  owns: [
    "src/core/stream-snapshot.ts#assertIdle",
    "src/core/stream-snapshot.ts#fetchStreamSnapshot",
  ],
  law: {
    statement:
      "Recheck exclusive ownership after notifying the cache. A synchronous subscriber can start observing, fetch the query or remove the new entry. Neither capture nor an abort during notification may interfere with that subscriber.",
    authority:
      "The stream snapshots guide and the regressions for reentrant cache listeners.",
    limits:
      "Interrupt from the cache addition or invalidation event. Removal is tested only for a new entry.",
  },
  histories: {
    enumerated: interruptions,
    states: ["abort", "observe", "fetch", "remove", "invalidation", "creation"],
  },
  label: (sample) => interruptionStates(sample).join("-"),
  reached: interruptionStates,
  ...effectChecks(
    ownership,
    ({ action }: Acquisition) => ({
      result: {
        abort: "abort",
        fetch: "busy",
        observe: "busy",
        remove: "removed",
      }[action],
      calls: 0,
      other: action === "fetch" ? 5 : undefined,
      cancelled: false,
      unhandled: 0,
    }),
    observeAcquisition
  ),
  calibrations: [
    corruptObservation(ownership, "fetch-invalidation", {
      name: "cancelled the subscriber",
      checkpoint: "cancelled",
      value: true,
    }),
    corruptObservation(ownership, "abort-creation", {
      name: "swallowed the abort",
      checkpoint: "result",
      value: "started",
    }),
  ],
});

const hashing = "snapshot-default-hash";
const hashChanges = ["invalidation", "creation", "publication"] as const;

type HashChange = (typeof hashChanges)[number];

const inspectHash = (phase: HashChange) =>
  Effect.promise(async () => {
    const client = makePreviouslyHashedClient();
    const queryKey = ["owned-hash"];
    const cache = client.getQueryCache();
    const { queryHash } = client.defaultQueryOptions({ queryKey });
    let calls = 0;

    if (phase === "invalidation") {
      client.setQueryData(queryKey, 9);
    }

    const stop = cache.subscribe((event) => {
      if (event.query.queryHash !== queryHash) {
        return;
      }

      if (
        (phase === "invalidation" &&
          event.type === "updated" &&
          event.action.type === "invalidate") ||
        (phase === "creation" && event.type === "added") ||
        (phase === "publication" &&
          event.type === "updated" &&
          event.action.type === "success")
      ) {
        changeHashing(client, queryKey);
        client.setQueryData(queryKey, 7);
      }
    });

    try {
      const result = await fetchStreamSnapshot(client, {
        queryKey,
        queryFn: () => {
          calls += 1;
          cache.get<number>(queryHash)?.setData(1, { manual: true });

          return 2;
        },
      });

      return {
        result,
        calls,
        owned: cache.get<number>(queryHash)?.state.data,
        next: client.getQueryData<number>(queryKey),
        entries: cache.getAll().length,
      };
    } finally {
      stop();
      client.clear();
    }
  });

oracleProperty({
  owns: [
    "src/core/stream-snapshot.ts#fetchStreamSnapshot",
    "src/core/stream-snapshot.ts#readCached",
  ],
  law: {
    statement:
      "Use the query hash chosen at acquisition throughout one snapshot. If prefix defaults change, the captured publication still comes from the owned query and data under the new hash stays intact.",
    authority:
      "ADR 0037 on native query identity and the stream snapshots guide on hashing through defaults.",
    limits:
      "Change prefix defaults during invalidation, creation or publication. The new entry has a different hash and its own value.",
  },
  histories: { enumerated: [...hashChanges], states: [...hashChanges] },
  label: (phase) => phase,
  reached: (phase) => [phase],
  ...effectChecks(
    hashing,
    (_: HashChange) => ({ result: 1, calls: 1, owned: 1, next: 7, entries: 2 }),
    inspectHash
  ),
  calibrations: [
    corruptObservation(hashing, "publication", {
      name: "read the other hash",
      checkpoint: "result",
      value: 7,
    }),
  ],
});
