import { oracleProperty } from "@tanstack/oracles";

import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import {
  failurePoints,
  replacementEvents,
  observeFailure,
  observeReplacement,
} from "../fixtures/snapshot-refetch";
import type { FailurePoint, Replacement } from "../fixtures/snapshot-refetch";

const ownership = "snapshot-refetch-ownership";

const cases = replacementEvents.flatMap((event) =>
  [false, true].flatMap((persisted) =>
    [true, false].map((selected) => ({ event, persisted, selected }))
  )
);

const states = ({ event, persisted, selected }: Replacement) => [
  event,
  persisted ? "persisted" : "direct",
  selected ? "select" : "raw",
];

const expected = ({ event, persisted, selected }: Replacement) => {
  const selectedValue = selected ? 11 : 1;

  const results = {
    finish: selectedValue,
    publish: selectedValue,
    fail: "failed",
    cancel: "cancelled",
    remove: "cancelled",
    reconnect: "cancelled",
    paused: "cancelled",
  };

  const fresh = event === "remove" || event === "finish" || event === "fail";
  const paused = event === "reconnect" || event === "paused";

  return {
    result: results[event],
    beforeRelease: {
      settled: true,
      status: event === "paused" ? "paused" : "fetching",
    },
    callbacks: {
      query: fresh ? "new" : "original",
      persister: !fresh && persisted ? "original" : "absent",
      select: !fresh && selected ? "original" : "absent",
    },
    next: fresh || paused ? 2 : undefined,
    interrupted:
      paused || event === "finish" || event === "fail"
        ? [false]
        : [true, false],
    data: 2,
    idle: true,
  };
};

oracleProperty({
  owns: [
    "src/core/stream-snapshot.ts#fetchStreamSnapshot",
    "src/core/stream-snapshot.ts#adopt",
    "src/core/stream-snapshot.ts#capture",
    "src/core/stream-snapshot.ts#restoreOptions",
    "src/core/stream-snapshot.ts#cancel",
    "src/core/stream-snapshot.ts#watchPausedFetch",
    "src/core/stream-snapshot.ts#onCancelled",
  ],
  law: {
    statement:
      "A snapshot only cancels and drains its own fetch. A replacement can finish independently with the application's callbacks. A publication before replacement belongs to the first caller, while replacing a paused or cancelled fetch cannot return old data.",
    authority:
      "The exclusive capture contract in the stream snapshot guide, spec/stream_snapshot.spock and the Query Core refetch regressions.",
    limits:
      "Replace a paused fetch while offline or on reconnect or start a successor on publication, cancellation, removal, completion or failure. Wait one event loop turn before releasing the successor. Check interruption only for replaced in-flight calls.",
  },
  histories: {
    enumerated: cases,
    states: [...replacementEvents, "direct", "persisted", "select", "raw"],
  },
  label: (history) => states(history).join("-"),
  reached: states,
  ...effectChecks(ownership, expected, observeReplacement),
  calibrations: [
    corruptObservation(ownership, "publish-persisted-select", {
      name: "interrupted the next fetch",
      checkpoint: "interrupted",
      value: [true, true],
    }),
    corruptObservation(ownership, "reconnect-direct-raw", {
      name: "returned the preexisting value",
      checkpoint: "result",
      value: 0,
    }),
    corruptObservation(ownership, "finish-direct-select", {
      name: "replaced the application's callbacks",
      checkpoint: "callbacks",
      value: { query: "original" },
    }),
  ],
});

const recovery = "snapshot-failure-recovery";

oracleProperty({
  owns: [
    "src/core/stream-snapshot.ts#execute",
    "src/core/stream-snapshot.ts#watchPausedFetch",
    "src/core/stream-snapshot.ts#fetchStreamSnapshot",
  ],
  law: {
    statement:
      "A recovered attempt cannot override restoration. Only the new attempt can start work on retry. Normal query errors follow Query Core, including its error callback. During cleanup, an interruption preserves the publication and a different failure overrides it.",
    authority:
      "The error and cancellation outcomes in the advanced helper reference, spec/stream_snapshot.spock and the existing persister regressions.",
    limits:
      "One attempt with an optional retry, a persister fallback, a failing QueryCache callback or a single synchronous publication followed by cleanup failure or cancellation.",
  },
  histories: { enumerated: [...failurePoints], states: [...failurePoints] },
  label: (point) => point,
  reached: (point) => [point],
  ...effectChecks(
    recovery,
    (point: FailurePoint) => ({
      result: {
        retry: 8,
        "retry-query": 2,
        fallback: 8,
        handler: "handler",
        cancel: 1,
        abort: 1,
        cleanup: "failure",
      }[point],
      attempts: point === "retry" || point === "retry-query" ? 2 : 1,
      refused: point === "retry-query",
      status: point === "handler" ? "error" : "success",
    }),
    observeFailure
  ),
  calibrations: [
    corruptObservation(recovery, "retry", {
      name: "leaked an earlier failure",
      checkpoint: "result",
      value: "failure",
    }),
    corruptObservation(recovery, "cancel", {
      name: "treated interruption as a failed finalizer",
      checkpoint: "result",
      value: "failure",
    }),
  ],
});
