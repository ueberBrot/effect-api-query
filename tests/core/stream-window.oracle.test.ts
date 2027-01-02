import { oracleProperty } from "@tanstack/oracles";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import { observeWindow } from "../fixtures/observe-window";
import {
  effectChecks,
  corruptObservation,
} from "../fixtures/oracle-checkpoints";
import { expectedWindow, WindowCase } from "../fixtures/stream-window";

const id = "stream-window";
const endings = WindowCase.fields.ending.literals;
const sizes = ["latest", 1, 2, 3, 10] as const;

const schedules = [
  { name: "deadline", deadline: 50, waits: [0, 49], quiet: 1 },
  { name: "pending", deadline: 50, waits: [0, 49], quiet: 0 },
  { name: "first", deadline: 50, waits: [], quiet: 100 },
  { name: "tie", deadline: 50, waits: [0, 50], quiet: 0 },
  { name: "late", deadline: 50, waits: [0, 51], quiet: 50 },
  { name: "burst", deadline: 50, waits: [0, 0, 0, 0, 0], quiet: 0 },
  { name: "restart", deadline: 50, waits: [0, 25, 1, 25], quiet: 25 },
  { name: "idle", deadline: 5, waits: [10, 2, 2, 10, 1], quiet: 5 },
  { name: "short", deadline: 1, waits: [0, 0, 1, 1, 0], quiet: 2 },
] as const;

const cancelOnWrite = {
  name: "cancelOnWrite",
  deadline: 50,
  waits: [],
  quiet: 0,
  ending: "cancel",
  cancelOnWrite: true,
} as const;

const enumerated = sizes.flatMap((size) => [
  ...schedules.flatMap((schedule) =>
    endings.map((ending) => ({ ...schedule, size, ending }))
  ),
  { ...cancelOnWrite, size },
]);

const corruptions = [
  {
    name: "delay the next receipt until the batch is published",
    history: "deadline-10-complete",
    checkpoint: "arrivals",
    value: [0, 0, 50],
  },
  {
    name: "consume the rest of a burst after cancellation at the first write",
    history: "cancelOnWrite-latest-cancel",
    checkpoint: "arrivals",
    value: [0, 0, 0],
  },
  {
    name: "extend the deadline when a later snapshot arrives",
    history: "idle-latest-complete",
    checkpoint: "publishedAt",
    value: [0, 19, 30],
  },
  {
    name: "expose the latest snapshot before its deadline",
    history: "deadline-latest-complete",
    checkpoint: "visible",
    value: [1, 1, 3, 3],
  },
  {
    name: "publish an older live snapshot",
    history: "deadline-latest-complete",
    checkpoint: "publications",
    value: [1, 2],
  },
  {
    name: "lose an intermediate event from the accumulated batch",
    history: "deadline-10-complete",
    checkpoint: "publications",
    value: [[1], [1, 3]],
  },
  {
    name: "hold a full batch until the deadline",
    history: "deadline-2-complete",
    checkpoint: "publishedAt",
    value: [0, 50],
  },
  {
    name: "flush a cancelled batch after the deadline",
    history: "pending-10-cancel",
    checkpoint: "cached",
    value: [1, 2, 3],
  },
  {
    name: "drop the last snapshot on failure",
    history: "pending-latest-failure",
    checkpoint: "cached",
    value: 1,
  },
  {
    name: "return a stale snapshot on success",
    history: "pending-latest-complete",
    checkpoint: "outcome",
    value: 1,
  },
] as const;

oracleProperty({
  owns: [
    "src/core/streamed-query.ts#makeStreamQuery",
    "src/core/streamed-query.ts#prepareStream",
    "src/core/streamed-query.ts#prepareAccumulatedPolicy",
    "src/core/streamed-query.ts#prepareLivePolicy",
    "src/core/stream-publication.ts#publishStream",
  ],
  law: {
    statement:
      "Publish the first value immediately. The oldest pending value sets the deadline. Streamed queries publish every pending event at capacity or the deadline. Live queries with coalesceMs publish the newest snapshot at the deadline. Completion and failure flush pending data. Cancellation discards it.",
    authority:
      "ADR 0037, ADR 0039, ADR 0072 and Choose Stream History (Flush a quiet publication batch and Coalesce complete live snapshots).",
    limits:
      "Nonempty numeric RPC streams with a cold cache, unbounded history, no retries and cancellation with revert false. Advance the virtual clock before offering a value at the same instant as a deadline.",
  },
  histories: {
    enumerated,
    states: [
      ...endings,
      "live",
      "streamed",
      "first",
      "pending",
      "full batch",
      "deadline",
      "tie",
      "multiple windows",
      "cancelOnWrite",
    ],
  },
  label: ({ name, size, ending }) => `${name}-${size}-${ending}`,
  ...effectChecks(
    id,
    (history: (typeof enumerated)[number]) => expectedWindow(history),
    (history) => observeWindow(history).pipe(Effect.provide(TestClock.layer()))
  ),
  reached: (history, _, { arrivals, visible, publishedAt }) => {
    const { size, ending, deadline } = history;
    const states: string[] = [ending, size === "latest" ? "live" : "streamed"];
    const [, pending] = arrivals;
    const [, secondWrite] = publishedAt;

    if ("cancelOnWrite" in history) {
      states.push("cancelOnWrite");
    }

    if (pending === undefined) {
      return [...states, "first"];
    }

    const expires = pending + deadline;

    if (arrivals.includes(expires)) {
      states.push("tie");
    }

    if (secondWrite === expires) {
      states.push("deadline");
    } else if (
      size !== "latest" &&
      secondWrite !== undefined &&
      secondWrite === arrivals[size]
    ) {
      states.push("full batch");
    }

    if (publishedAt.length > 2) {
      states.push("multiple windows");
    }

    const last = visible.at(-1);

    if ((Array.isArray(last) ? last.length : last) !== arrivals.length) {
      states.push("pending");
    }

    return states;
  },
  calibrations: corruptions.map(({ history, ...corruption }) =>
    corruptObservation(id, history, corruption)
  ),
});
