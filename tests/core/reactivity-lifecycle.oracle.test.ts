import { oracleProperty } from "@tanstack/oracles";
import * as Effect from "effect/Effect";

import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import { makeReactivityTest } from "../fixtures/reactivity";
import {
  faults,
  reporters,
  expectedFailure,
  observeFailure,
} from "../fixtures/reactivity-failures";
import { histories, recordPasses } from "../fixtures/reactivity-passes";
import type { PassHistory } from "../fixtures/reactivity-passes";

const waiting = "reactivity-flush-lifecycle";
const both = ["first", "second"];

const expected = ({ name, running, close }: PassHistory) => {
  const listeners = close ? 0 : 3;
  const recheck = name === "recheck";
  const started = recheck ? 2 : running;
  const idle = { listeners, started, running: [], returned: both };
  const passes = [0, 1].slice(0, running);
  const remaining = name === "reverse" ? [0] : [1];

  const early =
    running === 0
      ? idle
      : { listeners, started: running, running: passes, returned: [] };

  const middle =
    started < 2
      ? idle
      : {
          listeners,
          started,
          running: remaining,
          returned: recheck ? ["first"] : [],
        };

  return { early, middle, late: idle };
};

oracleProperty({
  owns: [
    "src/core/reactivity-invalidation.ts#bindReactivityInvalidation",
    "src/core/reactivity-invalidation.ts#signalIdle",
    "src/core/reactivity-invalidation.ts#enqueue",
  ],
  law: {
    statement:
      "Scope closure drops queued work and releases listeners. Both flushes wait for every running pass. If the first waiter triggers a new pass, the second waits again.",
    authority:
      "ADR 0053 and the bridge model in reactivity_invalidation.spock.",
    limits:
      "Three subscriptions, up to two overlapping refetches, two waiters, closure before dispatch or in flight, and reentrant delivery from a returning waiter.",
  },
  histories: { enumerated: histories },
  label: ({ name }) => name,
  ...effectChecks(waiting, expected, (history) =>
    Effect.map(recordPasses(history), ({ observations }) => observations)
  ),
  calibrations: [
    corruptObservation(waiting, "queued", {
      name: "leaked a listener",
      checkpoint: "late",
      value: { listeners: 1, started: 0, running: [], returned: both },
    }),
    corruptObservation(waiting, "recheck", {
      name: "trusted a stale wake up",
      checkpoint: "middle",
      value: { listeners: 3, started: 2, running: [1], returned: both },
    }),
    corruptObservation(waiting, "reverse", {
      name: "returned while the first pass was still running",
      checkpoint: "middle",
      value: { listeners: 3, started: 2, running: [0], returned: both },
    }),
  ],
});

const recovery = "reactivity-admission-and-errors";

oracleProperty({
  owns: [
    "src/core/reactivity-invalidation.ts#isActive",
    "src/core/reactivity-invalidation.ts#enqueue",
    "src/core/reactivity-invalidation.ts#invalidateFilter",
    "src/core/reactivity-invalidation.ts#runBinding",
    "src/core/reactivity-invalidation.ts#runConcurrently",
    "src/core/reactivity-invalidation.ts#reportFailure",
  ],
  law: {
    statement:
      "Check admission both at delivery and before starting work. Report the original deferred error once. A failed handler or reporter cannot prevent the next trigger.",
    authority:
      "ADR 0053, the owner guard in ADR 0040 and the Reactivity guide.",
    limits:
      "Reject delivery or revoke admission, throw from the guard, binding or predicate. Omit the reporter, return normally, throw or reject. Retry with an active guard.",
  },
  histories: {
    enumerated: faults.flatMap((fault) =>
      reporters.map((reporter) => ({ fault, reporter }))
    ),
    states: [...faults, ...reporters],
  },
  label: ({ fault, reporter }) => [fault, reporter].join("-"),
  reached: ({ fault, reporter }) => [fault, reporter],
  ...effectChecks(recovery, expectedFailure, observeFailure),
  calibrations: [
    corruptObservation(recovery, "inactive-absent", {
      name: "accepted an inactive owner",
      checkpoint: "first",
      value: true,
    }),
    corruptObservation(recovery, "binding-throw", {
      name: "wrapped the binding error",
      checkpoint: "reported",
      value: [false],
    }),
    corruptObservation(recovery, "guard-reject", {
      name: "stopped dispatch after the reporter failed",
      checkpoint: "recovered",
      value: false,
    }),
  ],
});

const retirement = "reactivity-reentrant-retirement";
const duplicateTriggers = [1, 2, 4];

const observeRetirement = Effect.fnUntraced(function* observeRetirement(
  count: number
) {
  const { queryClient, reactivity, bind } = yield* makeReactivityTest();
  const user = ["user"];
  const group = ["group"];
  const data = [user, group];

  for (const key of data) {
    queryClient.setQueryData(key, 1);
  }

  let active = true;

  const bridge = yield* bind(
    [
      {
        keys: ["users:1"],
        filter: {
          queryKey: user,
          refetchType: "none",
          predicate: () => {
            queueMicrotask(() => {
              active = false;
            });
            reactivity.invalidateUnsafe(["groups"]);

            return true;
          },
        },
      },
      { keys: ["groups"], filter: { queryKey: group, refetchType: "none" } },
    ],
    { isActive: () => active }
  );

  for (let index = 0; index < count; index += 1) {
    reactivity.invalidateUnsafe(["users:1"]);
  }

  yield* bridge.flush;

  return {
    invalidated: data.map(
      (key) => queryClient.getQueryState(key)?.isInvalidated
    ),
  };
});

oracleProperty({
  owns: [
    "src/core/reactivity-invalidation.ts#enqueue",
    "src/core/reactivity-invalidation.ts#invalidateFilter",
    "src/core/reactivity-invalidation.ts#isActive",
  ],
  law: {
    statement:
      "Duplicate notifications cannot let a reentrant trigger overtake a previously queued owner retirement.",
    authority:
      "The per-microtask binding and owner retirement rules in ADR 0053.",
    limits:
      "One predicate schedules retirement and notifies a second binding. One to four synchronous triggers of the first binding precede dispatch.",
  },
  histories: { enumerated: duplicateTriggers },
  label: String,
  ...effectChecks(
    retirement,
    (_count: number) => ({ invalidated: [true, false] }),
    observeRetirement
  ),
  calibrations: [
    corruptObservation(retirement, "2", {
      name: "started a pass after retirement",
      checkpoint: "invalidated",
      value: [true, true],
    }),
  ],
});
