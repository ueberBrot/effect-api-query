import { setImmediate } from "node:timers/promises";

import { oracleProperty } from "@tanstack/oracles";
import { CancelledError, skipToken } from "@tanstack/query-core";
import * as Effect from "effect/Effect";

import { fetchStreamSnapshot } from "#effect-api-query/advanced";

import { captureFailure, recordUnhandledRejections } from "../fixtures/async";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import { makeQueryClient } from "../fixtures/query-cache";
import {
  expectedRollback,
  observeNestedSnapshot,
  observeRollback,
  SnapshotRollback,
  snapshotPredecessors,
} from "../fixtures/snapshot-rollback";

const rollback = "snapshot-reset-rollback";
const entries = SnapshotRollback.fields.entry.literals;
const stops = SnapshotRollback.fields.stop.literals;

const histories = entries.flatMap((entry) =>
  stops.flatMap((stop) =>
    (entry === "cached" || entry === "shared" ? [1, 3] : [1]).map(
      (updates) => ({ entry, stop, updates, previous: 9, incoming: 1 })
    )
  )
);

oracleProperty({
  owns: [
    "src/core/stream-snapshot.ts#fetchStreamSnapshot",
    "src/core/stream-snapshot.ts#onCancelled",
    "src/core/stream-snapshot.ts#capturePublication",
    "src/core/stream-snapshot.ts#cancel",
  ],
  law: {
    statement:
      "Cancelling a reset before any publication restores the previous entry and rejects the snapshot. After a publication the new history wins, even when a listener cancels immediately or the published array and update count equal the previous ones.",
    authority:
      "ADR 0037, spec/stream_refetch.spock, spec/stream_snapshot.spock and the stream snapshot helper reference.",
    limits:
      "An RPC history keeps one value. Start cold, from initial data, or from one or three writes. Include a stable shared array, an early cancellation and a caller abort during the return to idle.",
  },
  histories: {
    enumerated: histories,
    states: [...entries, ...stops, "one", "multiple"],
  },
  label: ({ entry, stop, updates }) => [entry, stop, updates].join("-"),
  reached: ({ entry, stop, updates }) => [
    entry,
    stop,
    updates === 1 ? "one" : "multiple",
  ],
  ...effectChecks(rollback, expectedRollback, observeRollback),
  calibrations: [
    corruptObservation(rollback, "cached-before-3", {
      name: "returned the previous entry",
      checkpoint: "result",
      value: [9],
    }),
    corruptObservation(rollback, "shared-publication-1", {
      name: "discarded a publication of the same value",
      checkpoint: "result",
      value: "cancelled",
    }),
  ],
});

const nested = "snapshot-preceding-notification";

oracleProperty({
  owns: [
    "src/core/stream-snapshot.ts#fetchStreamSnapshot",
    "src/core/stream-snapshot.ts#capturePublication",
  ],
  law: {
    statement:
      "Starting a snapshot inside the previous fetch's final cache notification still waits for the first publication of the new fetch.",
    authority:
      "The fresh mode contract in the snapshot guide and the subscriber regressions in stream-snapshot.test.ts.",
    limits:
      "A live RPC request ends successfully or fails. An existing cache subscriber immediately starts a snapshot. The second source is held until the first request returns.",
  },
  histories: {
    enumerated: [...snapshotPredecessors],
    states: [...snapshotPredecessors],
  },
  label: (point) => point,
  reached: (point) => [point],
  ...effectChecks(
    nested,
    () => ({ waiting: 1, result: 2, runs: 2, cached: 2, idle: true }),
    observeNestedSnapshot
  ),
  calibrations: [
    corruptObservation(nested, "success", {
      name: "replayed the old value",
      checkpoint: "result",
      value: 1,
    }),
  ],
});

const retirement = "snapshot-callback-retirement";
const orders = ["finish", "fail", "select-first", "abort-first"] as const;

type Order = (typeof orders)[number];

const inspectRetirement = (order: Order) =>
  Effect.flatMap(makeQueryClient(), (client) =>
    Effect.promise(async () => {
      const queryKey = ["retired-snapshot"];
      const controller = new AbortController();
      const failed = new Error("original failure");
      const reason = new Error("caller aborted");
      const racing = order === "select-first" || order === "abort-first";
      let calls = 0;
      let saved: (() => Promise<number>) | undefined;
      const unhandled = recordUnhandledRejections();

      try {
        const outcome = await captureFailure(
          fetchStreamSnapshot(
            client,
            {
              queryKey,
              queryFn: (ctx): number => {
                calls += 1;

                if (calls > 1) {
                  return 2;
                }

                const run = client
                  .getQueryCache()
                  .find<number, Error, number>({ queryKey })?.options.queryFn;

                if (run === undefined || run === skipToken) {
                  throw new Error("No active capture");
                }

                saved = async () => await run(ctx);

                if (order === "fail") {
                  throw failed;
                }

                if (order === "abort-first") {
                  controller.abort(reason);
                }

                if (racing) {
                  client.setQueryData(queryKey, 1);
                }

                if (order === "select-first") {
                  controller.abort(reason);
                }

                return 1;
              },
              select: (value) => {
                if (racing) {
                  throw failed;
                }

                return value;
              },
            },
            { signal: controller.signal }
          )
        );

        if (!saved) {
          throw new Error("Missing query callback");
        }

        const late = await captureFailure(saved());
        await setImmediate();
        const observed = outcome === reason ? "aborted" : outcome;

        return {
          result: outcome === failed ? "failed" : observed,
          refused: late instanceof CancelledError && late.revert === true,
          calls,
          unhandled: unhandled.count(),
        };
      } finally {
        unhandled.stop();
      }
    })
  );

oracleProperty({
  owns: [
    "src/core/stream-snapshot.ts#fetchStreamSnapshot",
    "src/core/stream-snapshot.ts#execute",
    "src/core/stream-snapshot.ts#capturePublication",
  ],
  law: {
    statement:
      "A callback retained with its original context cannot start another run once capture ends. When a caller abort and a throwing selection race, the earlier decision wins and the losing promise is handled.",
    authority:
      "The single-fetch ownership and first-decision rules of spec/stream_snapshot.spock and the stream snapshot guide.",
    limits:
      "Retain the query callback and the original Query Core context during one fetch. Invoke the pair after success, failure or a same-turn abort and publication. Ordinary refetches with new contexts are covered separately.",
  },
  histories: { enumerated: [...orders], states: [...orders] },
  label: (order) => order,
  reached: (order) => [order],
  ...effectChecks(
    retirement,
    (order: Order) => ({
      result: {
        finish: 1,
        fail: "failed",
        "select-first": "failed",
        "abort-first": "aborted",
      }[order],
      refused: true,
      calls: 1,
      unhandled: 0,
    }),
    inspectRetirement
  ),
  calibrations: [
    corruptObservation(retirement, "finish", {
      name: "started a second run",
      checkpoint: "calls",
      value: 2,
    }),
    corruptObservation(retirement, "abort-first", {
      name: "left an uncaught selector error",
      checkpoint: "unhandled",
      value: 1,
    }),
  ],
});
