import { setImmediate } from "node:timers/promises";

import { oracleProperty } from "@tanstack/oracles";
import * as Effect from "effect/Effect";

import { captureFailure, dieDefect, gate } from "../fixtures/async";
import {
  expectedReleases,
  makeStatusTree,
  observeReleases,
  RebuildCase,
} from "../fixtures/layer-rebuild";
import type { ReleasePlan } from "../fixtures/layer-rebuild";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import { disposedCode, isInterrupted } from "../fixtures/slow-cleanup";

const releases = "overlapping-layer-releases";

const orders = RebuildCase.fields.retries.literals.flatMap((retries) =>
  [false, true].flatMap((oldFirst) =>
    [false, true].flatMap((failOld) =>
      [false, true].map((failCurrent) => ({
        retries,
        oldFirst,
        failOld,
        failCurrent,
      }))
    )
  )
);

const releaseStates = ({ oldFirst, failCurrent, failOld }: ReleasePlan) => [
  oldFirst ? "old-first" : "current-first",
  failOld ? "old-failure" : "old-ok",
  failCurrent ? "current-failure" : "current-ok",
];

oracleProperty({
  owns: [
    "src/core/client-source.ts#closeAll",
    "src/core/client-source.ts#retire",
  ],
  law: {
    statement:
      "A replacement client can serve a call while prior builds release. Disposal must wait for every remaining release even if one fails. Every caller observes the first release failure.",
    authority:
      "ADRs 0060 and 0065 and the closed-tree invariant in spec/layer_rebuild.spock. Preserve the original error ordering when multiple releases fail.",
    limits:
      "One to three failed HTTP client constructions followed by a successful one. Complete releases in forward or reverse order with optional failures on the oldest and current builds.",
  },
  histories: {
    enumerated: orders,
    states: [...new Set(orders.flatMap(releaseStates))],
  },
  label: (plan) => [plan.retries, ...releaseStates(plan)].join("-"),
  reached: releaseStates,
  ...effectChecks(releases, expectedReleases, observeReleases),
  calibrations: [
    corruptObservation(releases, "1-current-first-old-ok-current-failure", {
      name: "returned with the old release pending",
      checkpoint: "finishedAtReturn",
      value: 1,
    }),
    corruptObservation(releases, "1-old-first-old-failure-current-failure", {
      name: "replaced the first failure with the current one",
      checkpoint: "result",
      value: "current",
    }),
  ],
});

const shared = "shared-layer-rebuild";

const endings = [
  "ready",
  "failed",
  "missing",
  "release-failed",
  "disposed",
] as const;

const attempts = endings.flatMap((ending) =>
  [0, 1, 2].map((abort) => ({ ending, abort }))
);

type Attempt = (typeof attempts)[number];

const expectedBuild = ({ ending, abort }: Attempt) => {
  const disposed = ending === "disposed";
  const success = ending === "ready";

  const [result, after] = {
    ready: ["ok", "ok"],
    failed: ["failed", "ok"],
    missing: ["InvalidHttpClient", "InvalidHttpClient"],
    "release-failed": ["failed", "ok"],
    disposed: ["interrupted", "UtilsDisposed"],
  }[ending];

  return {
    atSetup: 0,
    beforeRelease: success ? 2 : abort,
    replies: [0, 1].map((caller) => (caller < abort ? "interrupted" : result)),
    after,
    builds: disposed || success ? 1 : 2,
    released: disposed || success ? [0] : [0, 1],
    closed: true,
  };
};

const observeBuild = ({ ending, abort }: Attempt) =>
  Effect.promise(async () => {
    const opening = gate();
    const ready = gate();
    const closing = gate();
    const finish = gate();
    const released: number[] = [];
    const failed = new Error("client construction failed");
    const releaseFailure = new Error("release failed");
    let builds = 0;

    const http = makeStatusTree({
      missingClient: ending === "missing",
      acquire: Effect.promise(async () => {
        builds += 1;
        opening.open();
        await ready.promise;
      }),
      ready: (build) => {
        if (
          build === 0 &&
          (ending === "failed" || ending === "release-failed")
        ) {
          throw failed;
        }
      },
      release: async (build) => {
        closing.open();
        await finish.promise;
        released.push(build);

        if (ending === "release-failed" && build === 0) {
          throw releaseFailure;
        }
      },
    });

    const call = async (controller?: AbortController) => {
      const request = captureFailure(
        http.status.read.call(
          controller ? { signal: controller.signal } : undefined
        )
      );

      const result = await request;

      if (result === "ok" || (await isInterrupted(request))) {
        return result === "ok" ? "ok" : "interrupted";
      }

      const defect = dieDefect(result);

      if (defect === failed || defect === releaseFailure) {
        return "failed";
      }

      return await disposedCode(request);
    };

    const atSetup = builds;
    const callers = [new AbortController(), new AbortController()];
    let complete = 0;

    const pending = callers.map(async (caller) => {
      const reply = await call(caller);
      complete += 1;

      return reply;
    });

    await opening.promise;

    for (const caller of callers.slice(0, abort)) {
      caller.abort();
    }

    await Promise.all(pending.slice(0, abort));
    const closingTree = ending === "disposed" ? http.dispose() : undefined;

    if (closingTree === undefined) {
      ready.open();
    }

    if (ending === "ready") {
      await Promise.all(pending);
    } else {
      await closing.promise;
      await setImmediate();
    }

    const beforeRelease = complete;
    finish.open();
    const replies = await Promise.all(pending);
    await closingTree;
    await setImmediate();
    const after = await call();
    const closed = await captureFailure(http.dispose());

    return {
      atSetup,
      beforeRelease,
      replies,
      after,
      builds,
      released,
      closed: closed === undefined,
    };
  });

oracleProperty({
  owns: [
    "src/core/client-source.ts#start",
    "src/core/client-source.ts#retire",
    "src/core/client-source.ts#track",
    "src/core/client-source.ts#trackedRunner",
  ],
  law: {
    statement:
      "Concurrent callers share a lazy client build. Callers can leave independently. A failed build releases before its remaining callers see the error. The next execution can retry, even when the last waiter aborted. A disposed tree cannot reopen.",
    authority:
      "ADR 0060, ADR 0065 and the call, leave, reject and close actions in spec/layer_rebuild.spock.",
    limits:
      "Two simultaneous HTTP calls. Abort zero, one or both. Check success, client failure, absent service, failing cleanup and disposal during acquisition. A completed retirement is not part of a later disposal.",
  },
  histories: {
    enumerated: attempts,
    states: [...endings, "leave-0", "leave-1", "leave-2"],
  },
  label: ({ ending, abort }) => `${ending}-leave-${abort}`,
  reached: ({ ending, abort }) => [ending, `leave-${abort}`],
  ...effectChecks(shared, expectedBuild, observeBuild),
  calibrations: [
    corruptObservation(shared, "failed-leave-1", {
      name: "failed before the release completed",
      checkpoint: "beforeRelease",
      value: 2,
    }),
    corruptObservation(shared, "failed-leave-2", {
      name: "kept an abandoned failure",
      checkpoint: "after",
      value: "failed",
    }),
  ],
});
