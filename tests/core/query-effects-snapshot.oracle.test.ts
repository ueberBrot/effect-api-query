import { oracleProperty } from "@tanstack/oracles";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { queryEffects, QueryClientService } from "#effect-api-query/advanced";

import { nextTurn } from "../fixtures/async";
import {
  effectChecks,
  corruptObservation,
} from "../fixtures/oracle-checkpoints";
import {
  holdSnapshot,
  operationOutcome,
  snapshotCaller,
  waiterOutcome,
  withQueryClient,
} from "../fixtures/query-operation";

const id = "query-effects-snapshot";

const actions = [
  "normal",
  "cached",
  "late",
  "early",
  "cached-abort",
  "caller",
  "fiber",
  "combined",
  "select",
] as const;

const views = ["live", "append"] as const;

const histories = views.flatMap((view) =>
  actions.flatMap((action) =>
    [false, true].map((seeded) => ({ view, action, seeded }))
  )
);

type Capture = (typeof histories)[number];

const cancellation = (action: Capture["action"]) => {
  const early = action === "early" || action === "cached-abort";
  const interrupt = action === "fiber" || action === "combined";
  const caller = early || action === "caller";

  return {
    early,
    interrupt,
    aborted: caller || interrupt,
    callerAborted: caller || action === "late",
  };
};

const model = ({ view, action, seeded }: Capture) => {
  const { early, interrupt, aborted, callerAborted } = cancellation(action);
  const cached = action === "cached" && seeded;
  const started = !cached && !early;
  const incoming = view === "live" ? 3 : [...(seeded ? [9] : []), 3];
  const previous = view === "live" ? 9 : [9];
  const retained = seeded ? previous : undefined;
  const fresh = Array.isArray(incoming) ? incoming.join("/") : String(incoming);
  const selected = cached ? "9" : fresh;
  const result = aborted || action === "select" ? "rejected" : selected;

  return {
    running: started ? 1 : 0,
    outcome: interrupt ? "interrupted" : result,
    lifetime: started ? [1, 1] : [0, 0],
    data: aborted || cached ? retained : incoming,
    fetchStatus: started || seeded ? "idle" : undefined,
    callerAborted,
  };
};

const observe = ({ view, action, seeded }: Capture) => {
  const caller = snapshotCaller();

  return Effect.gen(function* capture() {
    const client = yield* QueryClientService;
    const held = yield* holdSnapshot();

    const select = (values: readonly number[]) => {
      if (action === "select") {
        throw caller.reason;
      }

      return values.join("/");
    };

    const live = held.watch.liveOptions({
      retry: false,
      select: (value) => select([value]),
    });

    const pages = held.watch.streamedOptions({
      retry: false,
      refetchMode: "append",
      maxChunks: 2,
      select,
    });

    const queryKey = view === "live" ? live.queryKey : pages.queryKey;

    if (seeded) {
      if (view === "live") {
        client.setQueryData(live.queryKey, 9);
      } else {
        client.setQueryData(pages.queryKey, [9]);
      }
    }

    const controls =
      action === "normal" || action === "fiber"
        ? undefined
        : {
            signal: caller.signal,
            ...(action.startsWith("cached") && { mode: "cached" as const }),
          };

    const program =
      view === "live"
        ? queryEffects.streamSnapshot(live, controls)
        : queryEffects.streamSnapshot(pages, controls);

    if (action === "early" || action === "cached-abort") {
      caller.abort();
    }

    const fiber = yield* Effect.forkChild(
      operationOutcome(program, caller.reason),
      { startImmediately: true }
    );

    yield* Effect.raceFirst(held.started, Fiber.await(fiber));
    const running = client.isFetching();

    if (action === "caller") {
      caller.abort();
    }

    if (action === "fiber" || action === "combined") {
      yield* Fiber.interrupt(fiber);
    }

    yield* nextTurn;
    yield* held.publish;
    const settled = yield* Fiber.await(fiber);

    if (action === "late") {
      caller.abort();
    }

    yield* nextTurn;
    const state = client.getQueryState(queryKey);

    return {
      running,
      outcome: waiterOutcome(settled),
      lifetime: held.lifetime(),
      data: state?.data,
      fetchStatus: state?.fetchStatus,
      callerAborted: caller.signal.aborted,
    };
  }).pipe(withQueryClient);
};

oracleProperty({
  owns: [
    "src/core/query-effects.ts#queryEffects",
    "src/core/query-effects.ts#streamSnapshot",
    "src/core/query-effects.ts#try",
    "src/core/query-effects.ts#wrapError",
  ],
  law: {
    statement:
      "An exclusive snapshot follows both the fiber and caller cancellation signals. A prior abort acquires nothing. An in-flight abort ends the local source and leaves the old value. Successful publication caches the raw value and returns the selection. A cached hit starts no work.",
    authority: "ADR 0052 and the public fetchStreamSnapshot reference.",
    limits:
      "One live or append query, empty or successful cache, native projection, no controls or caller-provided signal, one new value on a held stream.",
  },
  histories: {
    enumerated: histories,
    states: [...views, ...actions, "cold", "seeded"],
  },
  label: ({ view, action, seeded }) =>
    [view, action, seeded ? "seeded" : "cold"].join("-"),
  reached: ({ view, action, seeded }) => [
    view,
    action,
    seeded ? "seeded" : "cold",
  ],
  ...effectChecks(id, model, observe),
  calibrations: [
    corruptObservation(id, "append-combined-seeded", {
      name: "lost fiber cancellation when combining signals",
      checkpoint: "data",
      value: [9, 3],
    }),
    corruptObservation(id, "live-caller-cold", {
      name: "lost the caller reason",
      checkpoint: "outcome",
      value: "unexpected",
    }),
    corruptObservation(id, "append-early-cold", {
      name: "entered the source after an early abort",
      checkpoint: "lifetime",
      value: [1, 1],
    }),
    corruptObservation(id, "live-cached-seeded", {
      name: "replaced a successful cached hit",
      checkpoint: "data",
      value: 3,
    }),
  ],
});
