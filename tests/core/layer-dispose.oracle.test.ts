import { setImmediate } from "node:timers/promises";

import { oracleProperty } from "@tanstack/oracles";
import { MutationObserver } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { configureUtils } from "#effect-api-query";

import { captureFailure, pauseInterceptor, gate } from "../fixtures/async";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import { makeQueryClient } from "../fixtures/query-cache";
import {
  disposeWithFakeTimers,
  resumeAtDeadline,
  makeReportTree,
  disposedCode,
  queryViews,
  startSlowCleanup,
  expectedRelease,
  observeSharedRelease,
} from "../fixtures/slow-cleanup";
import type { Execution } from "../fixtures/slow-cleanup";

const deadline = "layer-finalizer-deadlines";

const timings = [
  { name: "shorten", limits: [19, 5], check: 5 },
  { name: "keep", limits: [5, 19], check: 5 },
  { name: "limit", limits: [Number.POSITIVE_INFINITY, 10], check: 10 },
  { name: "maximum", limits: [2_147_483_647], check: 2_147_483_647 },
] as const;

const reads = [
  ...timings,
  { name: "default", limits: [undefined], check: 5000 },
  { name: "unlimited", limits: [Number.POSITIVE_INFINITY], check: 10_000 },
  { name: "default-first", limits: [undefined, 9000], check: 5000 },
] as const;

interface Timing {
  readonly view: Execution;
  readonly name: string;
  readonly limits: readonly (number | undefined)[];
  readonly check: number;
}

const deadlines: Timing[] = [
  ...queryViews.flatMap((view) => reads.map((t) => ({ ...t, view }))),
  ...(["call", "mutation"] as const).flatMap((view) =>
    timings.map((t) => ({ ...t, view, check: t.check + 5000 }))
  ),
];

const expectedDeadline = ({ view, limits, check }: Timing) => {
  const drain = view === "call" || view === "mutation";

  const limit =
    Math.min(...limits.map((timeout) => timeout ?? 5000)) + (drain ? 5000 : 0);

  const eventsAt = (time: number) =>
    time >= limit ? ["opened", "closed"] : ["opened"];

  return {
    before: eventsAt(check - 1),
    after: eventsAt(check),
    events:
      check >= limit
        ? ["opened", "closed", "cleaned"]
        : ["opened", "cleaned", "closed"],
    interrupted: true,
    failures: 0,
    timers: 0,
  };
};

const observeDeadline = (timing: Timing) =>
  Effect.promise(async () => {
    const { events, http, interrupted, released } = await startSlowCleanup(
      timing.view
    );

    let failures = 0;

    const dispose = async () => {
      const results = await Promise.all(
        timing.limits.map(
          async (timeoutMs) =>
            await captureFailure(
              http.dispose(timeoutMs === undefined ? undefined : { timeoutMs })
            )
        )
      );

      failures = results.filter((result) => result !== undefined).length;
    };

    try {
      const { disposed, before, after, timers } = await disposeWithFakeTimers(
        dispose,
        timing.check,
        events
      );

      released.open();
      await disposed;

      return {
        before,
        after,
        events,
        interrupted: await interrupted,
        failures,
        timers,
      };
    } finally {
      released.open();
    }
  });

oracleProperty({
  owns: [
    "src/core/client-source.ts#startTimer",
    "src/core/client-source.ts#makeLimit",
    "src/core/client-source.ts#disposeDeadlineMs",
    "src/core/client-source.ts#closeAll",
  ],
  law: {
    statement:
      "Disposal interrupts reads and waits for their cleanup for five seconds by default, or for the shortest supplied limit. Infinity permits unbounded cleanup. Calls and mutations drain until their deadline and then get another five seconds for cleanup.",
    authority: "ADRs 0065, 0071 and 0072 and spec/layer_dispose.spock.",
    limits:
      "Hold an HTTP finalizer open. Compare Layer releases one millisecond before and exactly at each bound, then complete cleanup. Each simultaneous dispose must resolve and clear its timers.",
  },
  histories: {
    enumerated: deadlines,
    states: [...queryViews, "call", "mutation", ...reads.map((t) => t.name)],
  },
  label: ({ view, name }) => `${view}-${name}`,
  reached: ({ view, name }) => [view, name],
  ...effectChecks(deadline, expectedDeadline, observeDeadline),
  calibrations: [
    corruptObservation(deadline, "live-shorten", {
      name: "ignored a shorter deadline",
      checkpoint: "after",
      value: ["opened"],
    }),
    corruptObservation(deadline, "mutation-keep", {
      name: "closed before mutation cleanup grace",
      checkpoint: "before",
      value: ["opened", "closed"],
    }),
  ],
});

const makeReadyReports = (building = false) => {
  const events: string[] = [];
  const opened = gate();

  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      const result = request.method === "POST" ? "saved" : "read";
      events.push(result);

      return HttpClientResponse.fromWeb(request, Response.json(result));
    })
  );

  const http = makeReportTree(
    client,
    (event) => {
      events.push(event);

      if (event === "opened") {
        opened.open();
      }
    },
    building ? Effect.never : Effect.void
  );

  return { http, events, opened };
};

const bounds = "dispose-input";

const invalid = [
  { name: "negative", value: -1 },
  { name: "negative-infinity", value: Number.NEGATIVE_INFINITY },
  { name: "nan", value: Number.NaN },
  { name: "overflow", value: 2_147_483_648 },
  { name: "string", value: "10" },
];

const inspectLimit = ({ value }: (typeof invalid)[number]) =>
  Effect.promise(async () => {
    const { http, events } = makeReadyReports();
    const options = { timeoutMs: 1 };
    Reflect.set(options, "timeoutMs", value);
    const rejection = await captureFailure(http.dispose(options));
    const read = await captureFailure(http.reports.read.call());
    await http.dispose({ timeoutMs: 0 });

    return {
      rejected: rejection instanceof TypeError,
      usable: read === "read",
      events,
    };
  });

oracleProperty({
  owns: ["src/core/client-source.ts#disposeDeadlineMs"],
  law: {
    statement:
      "Invalid timeout values fail with TypeError before starting disposal. The tree can still acquire a client and execute a request, and zero is a valid deadline.",
    authority: "ADR 0065 and the numeric DisposeOptions contract.",
    limits:
      "Reject non-numeric, negative, unrepresentable and oversized delays on an unused HTTP tree.",
  },
  histories: { enumerated: invalid, states: invalid.map((h) => h.name) },
  label: ({ name }) => name,
  reached: ({ name }) => [name],
  ...effectChecks(
    bounds,
    () => ({
      rejected: true,
      usable: true,
      events: ["opened", "read", "closed"],
    }),
    inspectLimit
  ),
  calibrations: [
    corruptObservation(bounds, "negative", {
      name: "disposed despite invalid deadline",
      checkpoint: "usable",
      value: false,
    }),
  ],
});

const holds = "held-mutation";
const phases = ["unused", "building", "ready"] as const;

const schedules = phases.flatMap((phase) =>
  [false, true].map((force) => ({ phase, force }))
);

type Schedule = (typeof schedules)[number];

const expectedHold = ({ phase, force }: Schedule) => {
  const finish = phase === "ready" && !force;
  const events: string[] = [];

  if (phase !== "unused") {
    events.push("opened");
  }

  if (phase === "ready") {
    events.push("read");
  }

  if (finish) {
    events.push("saved");
  }

  if (phase !== "unused") {
    events.push("closed");
  }

  return {
    closedAtCheck: !finish,
    refusal: "UtilsDisposed",
    late: "rejected",
    saved: finish,
    heldError: finish ? undefined : "UtilsDisposed",
    events,
  };
};

const observeHold = Effect.fnUntraced(function* observeHold({
  phase,
  force,
}: Schedule) {
  const queryClient = yield* makeQueryClient();
  const { http, opened, events } = makeReadyReports(phase === "building");
  const { intercepted, resumed, pauseThenNext } = pauseInterceptor();

  const save = configureUtils(http.reports.save, {
    mutation: { interceptors: [pauseThenNext] },
  });

  return yield* Effect.promise(async () => {
    const build =
      phase === "unused" ? undefined : captureFailure(http.reports.read.call());

    await (phase === "building" ? opened.promise : build);

    const held = captureFailure(
      new MutationObserver(queryClient, save.mutationOptions()).mutate()
    );

    await intercepted.promise;
    let closedAtCheck = false;

    const close = async () => {
      await http.dispose();
      closedAtCheck = true;
    };

    const closing = close();

    if (force) {
      await resumeAtDeadline(http.dispose, 0, resumed.open);
    }

    await setImmediate();
    const before = closedAtCheck;
    const refusal = await disposedCode(http.reports.read.call());

    const fallback = configureUtils(http.reports.save, {
      mutation: {
        interceptors: [
          async ({ next }) =>
            (await disposedCode(next())) === "UtilsDisposed"
              ? "rejected"
              : "unexpected",
        ],
      },
    });

    const late = await new MutationObserver(
      queryClient,
      fallback.mutationOptions()
    ).mutate();

    if (!force) {
      resumed.open();
    }

    await closing;
    await build;

    return {
      closedAtCheck: before,
      refusal,
      late,
      saved: (await held) === "saved",
      heldError: await disposedCode(held),
      events,
    };
  });
});

oracleProperty({
  owns: [
    "src/core/client-source.ts#closeAll",
    "src/core/client-source.ts#start",
    "src/core/client-source.ts#isBuilt",
    "src/core/client-source.ts#mutation",
  ],
  law: {
    statement:
      "Only a ready tree drains a mutation held by an interceptor. New requests are refused immediately, including a write whose interceptor handles the refusal. Disposal interrupts the first build and the shortest deadline ends an existing hold.",
    authority: "ADRs 0027, 0060, 0065, 0071 and spec/layer_dispose.spock.",
    limits:
      "Pause a mutation before next. Dispose with or without an immediately expiring second request on an unused, acquiring or ready HTTP tree. Resume at a forced deadline or after trying another call.",
  },
  histories: { enumerated: schedules, states: [...phases, "forced", "normal"] },
  label: ({ phase, force }) => `${phase}-${force ? "forced" : "normal"}`,
  reached: ({ phase, force }) => [phase, force ? "forced" : "normal"],
  ...effectChecks(holds, expectedHold, observeHold),
  calibrations: [
    corruptObservation(holds, "ready-normal", {
      name: "lost a held write",
      checkpoint: "saved",
      value: false,
    }),
  ],
});

const releases = "mutation-hold-end";
const stages = ["before", "after"] as const;

const observeRelease = Effect.fnUntraced(function* observeRelease(
  stage: (typeof stages)[number]
) {
  const queryClient = yield* makeQueryClient();
  const { http, events } = makeReadyReports();
  const { intercepted, resumed, pause } = pauseInterceptor();
  const failure = new Error("offline");

  const save = configureUtils(http.reports.save, {
    mutation: {
      interceptors: [
        async ({ next: execute }) => {
          const result = stage === "after" ? await execute() : undefined;
          await pause();

          if (result === undefined) {
            throw failure;
          }

          return result;
        },
      ],
    },
  });

  return yield* Effect.promise(async () => {
    await http.reports.read.call();

    const saving = captureFailure(
      new MutationObserver(queryClient, save.mutationOptions()).mutate()
    );

    await intercepted.promise;
    const closing = http.dispose();
    await setImmediate();
    const closedInInterceptor = events.includes("closed");
    resumed.open();
    const value = await saving;
    await setImmediate();
    const closedAfter = events.includes("closed");
    await http.dispose({ timeoutMs: 0 });
    await closing;

    return {
      closedInInterceptor,
      closedAfter,
      result: value === failure ? "offline" : value,
      events,
    };
  });
});

oracleProperty({
  owns: ["src/core/client-source.ts#mutation"],
  law: {
    statement:
      "Release a mutation hold as soon as the underlying request settles. When the interceptor fails before next, release on failure. Cleanup must finish without a forced deadline.",
    authority: "ADR 0071, original mutation interceptor and disposal examples.",
    limits:
      "A built client, with the interceptor paused either before failing or after one successful write. Check closure during that pause and after the mutation settles.",
  },
  histories: { enumerated: [...stages], states: [...stages] },
  label: (stage) => stage,
  reached: (stage) => [stage],
  ...effectChecks(
    releases,
    (stage: (typeof stages)[number]) => ({
      closedInInterceptor: stage === "after",
      closedAfter: true,
      result: stage === "after" ? "saved" : "offline",
      events:
        stage === "after"
          ? ["opened", "read", "saved", "closed"]
          : ["opened", "read", "closed"],
    }),
    observeRelease
  ),
  calibrations: [
    corruptObservation(releases, "after", {
      name: "held the tree until interceptor return",
      checkpoint: "closedInInterceptor",
      value: false,
    }),
  ],
});

const shared = "shared-layer-release";

const repeats = [1, 3].flatMap((repeat) =>
  [false, true].flatMap((fail) =>
    [false, true].map((nested) => ({ repeat, fail, nested }))
  )
);

oracleProperty({
  owns: [
    "src/core/client-source.ts#closeAll",
    "src/core/client-source.ts#dispose",
  ],
  law: {
    statement:
      "Repeated dispose calls share the same outcome, including a call inside the interrupted query's cleanup and another after release. The Layer closes once, and every caller receives a release defect if it fails.",
    authority: "ADR 0060 and ADR 0065 on repeated disposal.",
    limits:
      "One running HTTP query, successful or failing release, and up to three concurrent callers followed by one later caller.",
  },
  histories: {
    enumerated: repeats,
    states: ["normal", "nested", "failure", "success"],
  },
  label: ({ nested, fail, repeat }) =>
    `${nested ? "nested" : "normal"}-${fail ? "failure" : "success"}-${repeat}`,
  reached: ({ nested, fail }) => [
    nested ? "nested" : "normal",
    fail ? "failure" : "success",
  ],
  ...effectChecks(shared, expectedRelease, observeSharedRelease),
  calibrations: [
    corruptObservation(shared, "nested-failure-1", {
      name: "lost the release defect outside cleanup",
      checkpoint: "results",
      value: ["released", "failed", "released"],
    }),
  ],
});
