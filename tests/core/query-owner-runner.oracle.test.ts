import { getEventListeners } from "node:events";
import { setImmediate } from "node:timers/promises";

import { oracleProperty } from "@tanstack/oracles";
import { CancelledError } from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Stream from "effect/Stream";

import { createRpcQueryUtils, getExecutionCause } from "#effect-api-query";

import { captureFailure, gate } from "../fixtures/async";
import { group } from "../fixtures/effect-rpc";
import { fakeFlatClient } from "../fixtures/fake-clients";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import {
  acquireEmptyOwner,
  acquireTransportOwner,
  ownerFailures,
  reportedOnce,
} from "../fixtures/query-owner";
import { releaseDefects } from "../fixtures/stream-finalizers";

const runners = "owner-runner-interruption";
const policies = ["default", "interrupt", "drain"] as const;
const callers = ["absent", "open", "cancelled", "pre-aborted"] as const;

const plans = policies.flatMap((policy) =>
  callers.flatMap((caller) =>
    [true, false].map((fail) => ({ policy, caller, fail }))
  )
);

type Plan = (typeof plans)[number];

const expectedRunner = ({ policy, caller, fail }: Plan) => {
  const cancelled = caller === "cancelled" || caller === "pre-aborted";

  const stops =
    cancelled ||
    policy === "interrupt" ||
    (policy === "default" && caller === "open");

  const reasons = stops ? ["Interrupt"] : [];

  if (fail) {
    reasons.push("Die", "Die");
  }

  return {
    stoppedBeforeRetire: cancelled,
    stopped: stops,
    listenersAfterCancel: 0,
    callerAborted: cancelled,
    during: [],
    reasons,
    cause: fail ? "preserved" : "none",
    events: ["cleaned", "released"],
    listeners: 0,
  };
};

const pauseCleanup = (events: string[], fail: boolean) => {
  const finish = gate();
  let started = false;

  const cleanup = Effect.promise(async () => {
    started = true;
    await finish.promise;
    events.push("cleaned");
  }).pipe(
    Effect.andThen(fail ? Effect.failCause(releaseDefects) : Effect.void)
  );

  return { cleanup, finish: finish.open, started: () => started };
};

const observeRunner = ({ policy, caller, fail }: Plan) =>
  Effect.promise(async () => {
    const events: string[] = [];
    const owner = await acquireTransportOwner(events);
    const controller = new AbortController();
    const complete = gate();
    const release = pauseCleanup(events, fail);

    if (caller === "pre-aborted") {
      controller.abort();
    }

    const run = owner.wrapRunner(
      Effect.runPromiseExit,
      policy === "default"
        ? undefined
        : { interruptOnRetire: policy === "interrupt" }
    );

    const work = run(
      Effect.promise(async () => {
        await complete.promise;
      }).pipe(Effect.ensuring(release.cleanup)),
      caller === "absent" ? undefined : { signal: controller.signal }
    );

    if (caller === "cancelled") {
      controller.abort();
    }

    await setImmediate();
    const stoppedBeforeRetire = release.started();
    const closing = captureFailure(owner.dispose());
    await setImmediate();
    const during = [...events];
    const interrupted = release.started();

    const listenersAfterCancel =
      caller === "cancelled"
        ? getEventListeners(controller.signal, "abort").length
        : 0;

    complete.open();
    release.finish();
    const exit = await work;
    const result = await closing;

    const reasons = Exit.isFailure(exit)
      ? exit.cause.reasons.map((r) => r._tag)
      : [];

    const preserved =
      Exit.isFailure(exit) &&
      result instanceof AggregateError &&
      reportedOnce(result, exit.cause);

    return {
      stoppedBeforeRetire,
      stopped: interrupted,
      listenersAfterCancel,
      callerAborted: controller.signal.aborted,
      during,
      reasons,
      cause: result === undefined ? "none" : preserved && "preserved",
      events,
      listeners: getEventListeners(controller.signal, "abort").length,
    };
  });

const runnerStates = ({ policy, caller, fail }: Plan) => [
  policy,
  caller,
  fail ? "failed" : "clean",
];

oracleProperty({
  owns: [
    "src/core/query-owner.ts#acquireQueryOwner",
    "src/core/query-owner.ts#wrapRunner",
    "src/core/query-owner.ts#readExitFailure",
    "src/core/query-owner.ts#drainAcceptedWork",
    "src/core/query-owner.ts#track",
    "src/core/linked-abort.ts#linkRunner",
  ],
  law: {
    statement:
      "A caller signal enables interruption on owner retirement by default. The explicit policy may force interruption or draining. A caller's own cancellation always applies. Wait for cleanup, remove listeners and preserve the complete failed Exit cause once.",
    authority: "ADR 0040, ADR 0044 and WrapRunnerOptions.interruptOnRetire.",
    limits:
      "Use a real Effect runner and a paused finalizer. Vary the policy, absence of a signal, pre-abort, a later caller abort, and two simultaneous finalizer defects.",
  },
  histories: {
    enumerated: plans,
    states: [...policies, ...callers, "failed", "clean"],
  },
  label: (plan) => runnerStates(plan).join("-"),
  reached: runnerStates,
  ...effectChecks(runners, expectedRunner, observeRunner),
  calibrations: [
    corruptObservation(runners, "default-absent-clean", {
      name: "interrupted an unsignalled runner",
      checkpoint: "stopped",
      value: true,
    }),
    corruptObservation(runners, "default-open-failed", {
      name: "dropped the second cleanup failure",
      checkpoint: "reasons",
      value: ["Interrupt", "Die"],
    }),
  ],
});

const generated = "owner-bound-queries";
const views = ["query", "live", "streamed"] as const;

const queries = views.flatMap((view) =>
  [true, false].flatMap((fail) =>
    [true, false].map((root) => ({ view, fail, root }))
  )
);

type QueryCase = (typeof queries)[number];

const expectedQuery = ({ fail }: QueryCase) => ({
  same: true,
  other: "refused",
  old: "earlier",
  before: ["entered"],
  cancelled: true,
  events: ["entered", "cleaned", "released"],
  errors: fail ? 1 : 0,
  reasons: fail ? ["Interrupt", "Die", "Die"] : [],
  defects: fail,
});

const observeQuery = ({ view, fail, root }: QueryCase) =>
  Effect.promise(async () => {
    const events: string[] = [];
    const owner = await acquireTransportOwner(events);
    const next = await acquireEmptyOwner();
    const entered = gate();
    const release = pauseCleanup(events, fail);

    const task = Effect.sync(() => {
      events.push("entered");
      entered.open();
    }).pipe(Effect.andThen(Effect.never), Effect.ensuring(release.cleanup));

    const tree = createRpcQueryUtils(group, {
      client: fakeFlatClient(group, () =>
        view === "query" ? task : Stream.fromEffect(task)
      ),
    });

    const utils = root ? owner.trackUtils(tree) : tree;

    const watch = root
      ? utils.events.watch
      : owner.trackUtils(utils.events.watch);

    const read = root ? utils.health.ping : owner.trackUtils(utils.health.ping);

    const same =
      owner.trackUtils(read) === read && owner.trackUtils(watch) === watch;

    let other = "allowed";

    try {
      next.trackUtils(watch);
    } catch (error) {
      if (error instanceof Error && error.message.includes("already tracked")) {
        other = "refused";
      }
    } finally {
      await next.dispose();
    }

    const earlier = await captureFailure(
      owner.runMutation(async () => {
        await Promise.resolve();
        throw new Error("earlier");
      })
    );

    const { queryClient } = owner;

    const result = captureFailure(
      {
        query: async () =>
          await queryClient.query(read.queryOptions({ retry: false })),
        live: async () =>
          await queryClient.query(watch.liveOptions({ retry: false })),
        streamed: async () =>
          await queryClient.query(
            watch.streamedOptions({ maxChunks: 2, retry: false })
          ),
      }[view]()
    );

    await entered.promise;
    const disposing = captureFailure(owner.dispose());
    await setImmediate();
    const before = [...events];
    release.finish();
    const cancelled = await result;
    const outcome = await disposing;

    const errors: readonly unknown[] =
      outcome instanceof AggregateError ? outcome.errors : [];

    const cause = getExecutionCause(errors[0]);
    const defects = cause?.reasons.filter(Cause.isDieReason) ?? [];

    return {
      same,
      other,
      old: earlier instanceof Error ? earlier.message : "missing",
      before,
      cancelled: cancelled instanceof CancelledError,
      events,
      errors:
        outcome === undefined || outcome instanceof AggregateError
          ? errors.length
          : -1,
      reasons: cause?.reasons.map((reason) => reason._tag) ?? [],
      defects:
        defects.length === 2 &&
        defects.every((reason, i) => releaseDefects.reasons[i] === reason),
    };
  });

const queryStates = ({ view, fail, root }: QueryCase) => [
  view,
  fail ? "failure" : "clean",
  root ? "root" : "leaf",
];

oracleProperty({
  owns: [
    "src/core/query-owner.ts#acquireQueryOwner",
    "src/core/query-owner.ts#trackUtils",
    "src/core/query-owner.ts#drainAcceptedWork",
    "src/core/query-owner.ts#track",
    "src/core/linked-abort.ts#isQueryCancellation",
  ],
  law: {
    statement:
      "Tracking a utility twice is idempotent and cross-owner rebinding fails. Cancelling a generated query waits for finalizers. A wrapped failure and its runner Cause are one event. A previously settled failure does not reappear.",
    authority: "ADRs 0040 and 0044 and the complete Cause contract.",
    limits:
      "Track the root or leaf of an RPC tree and cancel a regular, live or streamed query through retirement, with and without finalizer defects.",
  },
  histories: {
    enumerated: queries,
    states: [...views, "failure", "clean", "root", "leaf"],
  },
  label: (q) => queryStates(q).join("-"),
  reached: queryStates,
  ...effectChecks(generated, expectedQuery, observeQuery),
  calibrations: [
    corruptObservation(generated, "streamed-failure-leaf", {
      name: "reported the wrapped cause twice",
      checkpoint: "errors",
      value: 2,
    }),
    corruptObservation(generated, "query-clean-root", {
      name: "transferred ownership",
      checkpoint: "other",
      value: "allowed",
    }),
  ],
});

const cacheFailure = "owner-cache-failures";
const stages = ["cancel", "clear", "both"] as const;

type FailureStage = (typeof stages)[number];

const observeCacheFailure = (stage: FailureStage) =>
  Effect.promise(async () => {
    const events: string[] = [];
    const owner = await acquireTransportOwner(events);
    const started = gate();
    const finish = gate();

    const query = captureFailure(
      owner.queryClient.query({
        queryKey: ["waiting"],
        retry: false,
        queryFn: async ({ signal }) => {
          started.open();
          await finish.promise;
          signal.throwIfAborted();

          return "done";
        },
      })
    );

    await started.promise;

    const stop = owner.queryClient.getQueryCache().subscribe(({ type }) => {
      if (type === "updated" && stage !== "clear") {
        throw new Error("cancel");
      }

      if (type === "removed" && stage !== "cancel") {
        throw new Error("clear");
      }
    });

    try {
      const result = await captureFailure(owner.dispose());

      const errors = ownerFailures(
        result instanceof AggregateError ? result : undefined
      );

      return { events, errors };
    } finally {
      stop();
      finish.open();
      await query;
    }
  });

oracleProperty({
  owns: ["src/core/query-owner.ts#retire"],
  law: {
    statement:
      "A native cache listener failure while cancelling or clearing queries is reported. Neither failure prevents the remaining cleanup steps.",
    authority:
      "ADR 0040 on collecting cleanup failures and attempting all releases.",
    limits:
      "A single fetching native query. Throw from its cache subscription on cancellation, removal or both.",
  },
  histories: { enumerated: [...stages], states: [...stages] },
  label: (stage) => stage,
  reached: (stage) => [stage],
  ...effectChecks(
    cacheFailure,
    (stage: FailureStage) => ({
      events: ["released"],
      errors: stage === "both" ? ["cancel", "clear"] : [stage],
    }),
    observeCacheFailure
  ),
  calibrations: [
    corruptObservation(cacheFailure, "both", {
      name: "skipped release after a cache failure",
      checkpoint: "events",
      value: [],
    }),
  ],
});

const calls = "owner-direct-call";

const observeCall = (signalled: boolean) =>
  Effect.promise(async () => {
    const events: string[] = [];
    const owner = await acquireTransportOwner(events);
    const entered = gate();
    const finish = gate();

    const task = Effect.promise(async () => {
      entered.open();
      await finish.promise;
    }).pipe(
      Effect.andThen(
        Effect.sync(() => {
          events.push("returned");
        })
      )
    );

    const tree = owner.trackUtils(
      createRpcQueryUtils(group, { client: fakeFlatClient(group, () => task) })
    );

    const result = captureFailure(
      tree.health.ping.call(
        signalled ? { signal: new AbortController().signal } : undefined
      )
    );

    await entered.promise;
    const disposal = owner.dispose();
    await setImmediate();
    const before = [...events];
    finish.open();
    const value = await result;
    const cause = getExecutionCause(value);
    await disposal;

    return {
      before,
      interrupted: cause !== undefined && Cause.hasInterruptsOnly(cause),
      events,
    };
  });

oracleProperty({
  owns: [
    "src/core/query-owner.ts#acquireQueryOwner",
    "src/core/query-owner.ts#wrapRunner",
    "src/core/query-owner.ts#trackUtils",
  ],
  law: {
    statement:
      "A direct call on a tracked ready client also uses the owner's runner. Retirement interrupts a signalled call and drains an unsignalled call.",
    authority:
      "ADR 0044 on binding leaf runners and the default WrapRunnerOptions policy.",
    limits:
      "A ready RPC client and a direct call with or without a caller signal. No native query participates.",
  },
  histories: { enumerated: [true, false], states: ["signalled", "plain"] },
  label: (signalled) => (signalled ? "signalled" : "plain"),
  reached: (signalled) => [signalled ? "signalled" : "plain"],
  ...effectChecks(
    calls,
    (signalled: boolean) => ({
      before: signalled ? ["released"] : [],
      interrupted: signalled,
      events: signalled ? ["released"] : ["returned", "released"],
    }),
    observeCall
  ),
  calibrations: [
    corruptObservation(calls, "plain", {
      name: "released during the pending call",
      checkpoint: "before",
      value: ["released"],
    }),
  ],
});

const handoff = "owner-runner-settled";

const runnerHandoff = (afterWrite: boolean) =>
  Effect.promise(async () => {
    const owner = await acquireEmptyOwner();

    const running = owner.wrapRunner(Effect.runPromiseExit)(
      Effect.die("read failed")
    );

    if (afterWrite) {
      await owner.runMutation(Promise.resolve.bind(Promise, "saved"));
    }

    const closed = captureFailure(owner.dispose());
    const exit = await running;
    const report = await closed;

    const preserved =
      Exit.isFailure(exit) &&
      report instanceof AggregateError &&
      reportedOnce(report, exit.cause);

    return {
      failed: Exit.isFailure(exit),
      reported: report === undefined ? false : preserved || "unexpected",
    };
  });

oracleProperty({
  owns: [
    "src/core/query-owner.ts#invoke",
    "src/core/query-owner.ts#track",
    "src/core/query-owner.ts#drainAcceptedWork",
  ],
  law: {
    statement:
      "A failed runner Exit is reported when the owner was already retiring as the runner finished. Once the owner accepted that Exit while active, the caller alone receives it.",
    authority:
      "ADR 0040 and spec/query_owner.spock on failures while draining.",
    limits:
      "Start a failing Effect and retire immediately or after awaiting a separate, immediately successful mutation.",
  },
  histories: {
    enumerated: [false, true],
    states: ["immediate", "after-write"],
  },
  label: (afterWrite) => (afterWrite ? "after-write" : "immediate"),
  reached: (afterWrite) => [afterWrite ? "after-write" : "immediate"],
  ...effectChecks(
    handoff,
    (afterWrite: boolean) => ({ failed: true, reported: !afterWrite }),
    runnerHandoff
  ),
  calibrations: [
    corruptObservation(handoff, "after-write", {
      name: "reported a previously completed Exit",
      checkpoint: "reported",
      value: true,
    }),
  ],
});
