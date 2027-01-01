import { createHook } from "node:async_hooks";
import { setImmediate } from "node:timers/promises";

import { oracleProperty } from "@tanstack/oracles";
import * as Effect from "effect/Effect";

import { fetchStreamSnapshot } from "#effect-api-query/advanced";

import { captureFailure } from "../fixtures/async";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import { makeQueryClient } from "../fixtures/query-cache";
import { replaySnapshot } from "../fixtures/snapshot-run";

const settlement = "snapshot-first-decision";
const winners = ["publish", "cancel", "abort", "time_out"] as const;

const outcome = {
  publish: "Value",
  cancel: "Cancelled",
  abort: "Aborted",
  time_out: "TimedOut",
  restore: "Value",
  lose: "Failed",
};

const owned = [
  "src/core/stream-snapshot.ts#fetchStreamSnapshot",
  "src/core/stream-snapshot.ts#cancelled",
  "src/core/stream-snapshot.ts#run",
  "src/core/stream-snapshot.ts#onAbort",
  "src/core/stream-snapshot.ts#onCancelled",
  "src/core/stream-snapshot.ts#capturePublication",
  "src/core/stream-snapshot.ts#cancel",
  "src/core/stream-snapshot.ts#adopt",
  "src/core/stream-snapshot.ts#execute",
  "src/core/stream-snapshot.ts#track",
  "src/core/stream-snapshot.ts#watchPausedFetch",
  "src/core/stream-snapshot.ts#restoreOptions",
];

const stopped = {
  timer: false,
  listener: false,
  subscribed: false,
  ownerListeners: 0,
  idle: true,
  restored: true,
};

const simultaneous = winners.flatMap((first) => {
  const next = winners.filter(
    (event) =>
      first !== event &&
      (event === "abort" ||
        event === "time_out" ||
        first === "abort" ||
        first === "time_out")
  );

  return [...next, "none" as const].flatMap((second) =>
    (["clean", "break"] as const).map((end) => ({ first, second, end }))
  );
});

const races = [
  ...simultaneous,
  { first: "restore", second: "none", end: "clean" } as const,
  { first: "restore", second: "none", end: "break" } as const,
];

type Race = (typeof races)[number];

const expectedRace = ({ first, end }: Race) => ({
  before: {
    outcome: "Pending",
    timer: true,
    listener: true,
    subscribed: true,
    executions: 1,
    idle: false,
  },
  abortDetached: true,
  cancelledDetached: true,
  draining: {
    outcome: "Pending",
    ...stopped,
    executions: 1,
    refused: false,
    interrupted: true,
  },
  final: {
    outcome:
      outcome[first] === "Value" && end === "break" ? "Failed" : outcome[first],
    ...stopped,
    executions: 1,
    refused: false,
    interrupted: true,
  },
});

const raceStates = ({ first, second, end }: Race) => [
  first,
  second === "none" ? "single" : "same-turn",
  end,
];

const inspectRace = ({ first, second, end }: Race) =>
  Effect.promise(async () => {
    const events = second === "none" ? [first] : [first, second];

    const { during, after, last } = await replaySnapshot([
      ["start"],
      events,
      [end],
    ]);

    const [before, draining] = after;
    const offset = (event: Race["first"]) => during[events.indexOf(event) + 1];

    return {
      before: {
        outcome: before?.outcome,
        timer: before?.timer,
        listener: before?.listener,
        subscribed: before?.subscribed,
        executions: before?.executions,
        idle: before?.idle,
      },
      abortDetached:
        !events.includes("abort") || offset("abort")?.listener === false,
      cancelledDetached:
        !events.includes("cancel") || offset("cancel")?.ownerListeners === 0,
      draining,
      final: last,
    };
  });

oracleProperty({
  owns: owned,
  law: {
    statement:
      "The first publication, restored value, cancellation, caller abort or timeout decides the result. Stop listening, cancel the exact fetch and wait for its cleanup. A cleanup failure supersedes a captured value. An earlier abort, timeout or cancellation keeps its reason.",
    authority:
      "spec/stream_snapshot.spock, the stream snapshot guide and the advanced helper reference.",
    limits:
      "One running invocation from a persister with old data. Race two permitted events in the same turn, or deliver just one. Include a persister that restores data while its request is pending. Complete or fail cleanup in the next turn.",
  },
  histories: {
    enumerated: races,
    states: [...winners, "restore", "single", "same-turn", "clean", "break"],
  },
  label: ({ first, second, end }) => [first, second, end].join("-"),
  reached: raceStates,
  ...effectChecks(settlement, expectedRace, inspectRace),
  calibrations: [
    corruptObservation(settlement, "publish-abort-clean", {
      name: "returned before cleanup",
      checkpoint: "draining",
      value: { outcome: "Value" },
    }),
    corruptObservation(settlement, "abort-publish-break", {
      name: "lost the request reason",
      checkpoint: "final",
      value: { outcome: "Failed" },
    }),
  ],
});

const deferred = "snapshot-persister-late-start";
const endings = ["abort", "cancel", "time_out", "restore", "lose"] as const;

const starts = endings.flatMap((decision) =>
  [true, false].flatMap((sameTurn) =>
    [false, true].map((independent) => ({ decision, sameTurn, independent }))
  )
);

type Delayed = (typeof starts)[number];

const lateStates = ({ decision, sameTurn, independent }: Delayed) => [
  decision,
  sameTurn ? "same-turn" : "later",
  independent ? "independent" : "native",
];

const inspectLate = ({ decision, sameTurn, independent }: Delayed) =>
  Effect.promise(async () => {
    const onSettlement = decision === "restore" || decision === "lose";

    const immediate = onSettlement
      ? (["start_on_settle", decision] as const)
      : ([decision, "start"] as const);

    const { last } = await replaySnapshot(
      sameTurn ? [immediate] : [[decision], ["start"]],
      independent
    );

    return last;
  });

oracleProperty({
  owns: owned,
  law: {
    statement:
      "After the wait ends, a delayed persister cannot start new work. A late invocation receives a reverting cancellation while the original caller keeps the first decision.",
    authority:
      "spec/stream_snapshot.spock on late starts and existing persister regressions.",
    limits:
      "One withheld invocation with the native signal or an independent signal. Release it immediately on cancellation, abort or timeout, from the cache settlement callback on restoration or failure, or in a later turn.",
  },
  histories: {
    enumerated: starts,
    states: [...endings, "same-turn", "later", "independent", "native"],
  },
  label: (sample) => lateStates(sample).join("-"),
  reached: lateStates,
  ...effectChecks(
    deferred,
    ({ decision }: Delayed) => ({
      outcome: outcome[decision],
      ...stopped,
      executions: 0,
      refused: true,
      interrupted: false,
    }),
    inspectLate
  ),
  calibrations: [
    corruptObservation(deferred, "cancel-same-turn-independent", {
      name: "started after cancellation",
      checkpoint: "executions",
      value: 1,
    }),
    corruptObservation(deferred, "restore-later-native", {
      name: "returned the old cache entry",
      checkpoint: "outcome",
      value: "old",
    }),
  ],
});

const completion = "snapshot-completion";
const completions = ["finish", "fail", "restore"] as const;

type Completion = (typeof completions)[number];

const inspectCompletion = (action: Completion) =>
  Effect.flatMap(makeQueryClient(), (client) =>
    Effect.promise(async () => {
      const failure = new Error("query failed");
      const pending = new Set<number>();
      let starting = true;

      const hook = createHook({
        init(id, type) {
          if (starting && type === "PROMISE") {
            pending.add(id);
          }
        },
        promiseResolve(id) {
          pending.delete(id);
        },
      });

      try {
        hook.enable();

        const capture = fetchStreamSnapshot(client, {
          queryKey: ["terminal-snapshot"],
          queryFn: () => {
            if (action === "fail") {
              throw failure;
            }

            return 1;
          },
          ...(action === "restore" && { persister: () => 9 }),
        });

        starting = false;
        const result = await captureFailure(capture);
        await setImmediate();

        return {
          result: result === failure ? "failure" : result,
          pending: pending.size,
        };
      } finally {
        hook.disable();
      }
    })
  );

oracleProperty({
  owns: ["src/core/stream-snapshot.ts#fetchStreamSnapshot"],
  law: {
    statement:
      "Completion or failure settles every promise created while acquiring a snapshot, even without an intermediate publication.",
    authority:
      "The snapshot cleanup invariant in spec/stream_snapshot.spock and the repository's asynchronous leak checks.",
    limits:
      "Use synchronous completion, a synchronous throw or immediate restoration. Track only promises created on this call stack and check settlement after the next event loop turn. No paused or detached work.",
  },
  histories: { enumerated: [...completions], states: [...completions] },
  label: (action) => action,
  reached: (action) => [action],
  ...effectChecks(
    completion,
    (action: Completion) => ({
      result: { finish: 1, fail: "failure", restore: 9 }[action],
      pending: 0,
    }),
    inspectCompletion
  ),
  calibrations: [
    corruptObservation(completion, "finish", {
      name: "left a wait pending",
      checkpoint: "pending",
      value: 1,
    }),
  ],
});
