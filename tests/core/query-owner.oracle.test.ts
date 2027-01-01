import { oracleProperty } from "@tanstack/oracles";
import { CancelledError } from "@tanstack/query-core";
import * as Effect from "effect/Effect";

import { acquireQueryOwner } from "#effect-api-query/advanced";

import { captureFailure, gate } from "../fixtures/async";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import {
  acquireEmptyOwner,
  acquireResources,
  expectedReleaseFailures,
  expectedRetirement,
  observeRetirement,
  ownerFailures,
  reportedOnce,
  RetirementCase,
  observeOwnerCaches,
  cacheChoices,
} from "../fixtures/query-owner";
import type { Retirement } from "../fixtures/query-owner";

const retirement = "owner-retirement";
const { order, releases } = RetirementCase.fields;

const histories = order.literals.flatMap((sequence) =>
  releases.literals.flatMap((release) =>
    [false, true].flatMap((nested) =>
      [false, true].flatMap((readFails) =>
        [false, true].map((writeFails) => ({
          order: sequence,
          releases: release,
          nested,
          readFails,
          writeFails,
        }))
      )
    )
  )
);

const states = (history: Retirement) => [
  history.order,
  history.releases,
  history.nested ? "nested" : "flat",
  history.readFails ? "read-failed" : "read-aborted",
  history.writeFails ? "write-failed" : "write-ok",
];

oracleProperty({
  owns: [
    "src/core/query-owner.ts#retire",
    "src/core/query-owner.ts#dispose",
    "src/core/query-owner.ts#drainAcceptedWork",
    "src/core/query-owner.ts#track",
    "src/core/query-owner.ts#assertActive",
    "src/core/query-owner.ts#commit",
    "src/core/query-owner.ts#isActive",
    "src/core/query-owner.ts#borrow",
  ],
  law: {
    statement:
      "An owner retires immediately, rejecting new work and ignoring late cache commits. It interrupts queries, drains all accepted work before clearing its cache and releases only acquired resources in reverse order. Every failure remains visible once, including a mutation tracked at two levels.",
    authority:
      "ADR 0040, spec/query_owner.spock and the nested runMutation regression.",
    limits:
      "One native query with delayed cleanup and one mutation in both completion orders. Retire externally or synchronously inside nested work. Hold the first release open and allow failures in either task or either release.",
  },
  histories: {
    enumerated: histories,
    states: [
      ...order.literals,
      ...releases.literals,
      "nested",
      "flat",
      "read-failed",
      "read-aborted",
      "write-failed",
      "write-ok",
    ],
  },
  label: (history) => states(history).join("-"),
  reached: states,
  ...effectChecks(retirement, expectedRetirement, observeRetirement),
  calibrations: [
    corruptObservation(
      retirement,
      "write-first-neither-flat-read-aborted-write-ok",
      {
        name: "released before query cleanup",
        checkpoint: "during",
        value: ["seed", "abort", "write", "clear", "client"],
      }
    ),
    corruptObservation(
      retirement,
      "read-first-both-nested-read-failed-write-failed",
      {
        name: "counted one nested rejection twice",
        checkpoint: "errors",
        value: ["read", "write", "write", "client", "scope"],
      }
    ),
  ],
});

const startup = "owner-setup-rollback";

const rollback = (mode: Retirement["releases"]) =>
  Effect.promise(async () => {
    const startFailure = new Error("startup");
    const events: string[] = [];

    const result = await captureFailure(
      acquireQueryOwner(async (setup) => {
        await acquireResources(setup, events, mode);

        return await setup.acquire(
          () => {
            throw startFailure;
          },
          () => {
            events.push("unacquired");
          }
        );
      })
    );

    const aggregate = result instanceof AggregateError;
    const cleanup = aggregate ? result.cause : undefined;

    return {
      events,
      startup: aggregate
        ? result.errors[0] === startFailure
        : result === startFailure,
      sameCleanup:
        !aggregate ||
        (cleanup instanceof AggregateError && cleanup === result.errors[1]),
      errors: ownerFailures(
        cleanup instanceof AggregateError ? cleanup : undefined
      ),
    };
  });

oracleProperty({
  owns: [
    "src/core/query-owner.ts#acquireQueryOwner",
    "src/core/query-owner.ts#acquire",
    "src/core/query-owner.ts#retire",
  ],
  law: {
    statement:
      "An acquisition failure unwinds only earlier successful acquisitions. Release failures never stop rollback. The caller receives the original startup error and any cleanup errors.",
    authority: "ADR 0040 and the owner startup failure contract.",
    limits:
      "Borrow a resource, acquire a scope and client, then fail the third acquisition with zero to two rollback failures.",
  },
  histories: {
    enumerated: [...releases.literals],
    states: [...releases.literals],
  },
  label: (mode) => mode,
  reached: (mode) => [mode],
  ...effectChecks(
    startup,
    (mode: Retirement["releases"]) => ({
      events: ["client", "scope"],
      startup: true,
      sameCleanup: true,
      errors: expectedReleaseFailures(mode),
    }),
    rollback
  ),
  calibrations: [
    corruptObservation(startup, "client", {
      name: "skipped the scope on failure",
      checkpoint: "events",
      value: ["client"],
    }),
  ],
});

const cancellations = "owner-aborted-query";
const reasons = ["native", "dom", "error", "refused"] as const;

const cancellationsBySignal = reasons.flatMap((reason) =>
  [false, true].flatMap((aborted) =>
    [false, true].map((mutation) => ({ reason, aborted, mutation }))
  )
);

type Cancellation = (typeof cancellationsBySignal)[number];

const cancellationResult = ({ reason, aborted, mutation }: Cancellation) => {
  const ignore =
    !mutation &&
    (reason === "refused" ||
      (aborted && (reason === "native" || reason === "dom")));

  return { reported: !ignore, ran: false };
};

const observeCancellation = ({ reason, aborted, mutation }: Cancellation) =>
  Effect.promise(async () => {
    const owner = await acquireEmptyOwner();
    const caller = new AbortController();
    const finish = gate();

    const error = {
      native: new CancelledError(),
      dom: new DOMException("abort", "AbortError"),
      error: new Error("failure"),
    };

    let ran = false;

    const work = async () => {
      await finish.promise;

      if (reason === "refused") {
        await owner.runMutation(async () => {
          ran = true;
          await Promise.resolve();
        });

        return;
      }

      throw error[reason];
    };

    const result = captureFailure(
      mutation ? owner.runMutation(work) : owner.runQuery(work, caller.signal)
    );

    const close = captureFailure(owner.dispose());

    if (aborted) {
      caller.abort();
    }

    finish.open();
    const actual = await result;
    const outcome = await close;

    const reported =
      outcome instanceof AggregateError &&
      actual instanceof Error &&
      reportedOnce(outcome, actual);

    return {
      reported: outcome === undefined ? false : reported || "unexpected",
      ran,
    };
  });

const cancellationStates = ({ reason, aborted, mutation }: Cancellation) => [
  reason,
  aborted ? "aborted" : "open",
  mutation ? "mutation" : "query",
];

oracleProperty({
  owns: [
    "src/core/query-owner.ts#track",
    "src/core/query-owner.ts#drainAcceptedWork",
    "src/core/linked-abort.ts#isQueryCancellation",
  ],
  law: {
    statement:
      "Only an aborted query may ignore a cancellation error. A query that cannot start its runner after retirement ends cleanly. Mutations and unrelated errors still report their rejection.",
    authority: "ADR 0040, query owner runQuery and spec/query_owner.spock.",
    limits:
      "Abort the caller signal or leave it intact, then settle an already accepted query or mutation with a native cancellation, DOM abort, unrelated error or retired runner.",
  },
  histories: {
    enumerated: cancellationsBySignal,
    states: [...reasons, "aborted", "open", "query", "mutation"],
  },
  label: (history) => cancellationStates(history).join("-"),
  reached: cancellationStates,
  ...effectChecks(cancellations, cancellationResult, observeCancellation),
  calibrations: [
    corruptObservation(cancellations, "error-aborted-query", {
      name: "swallowed a cleanup failure",
      checkpoint: "reported",
      value: false,
    }),
  ],
});

const cacheIsolation = "owner-cache-isolation";

oracleProperty({
  owns: ["src/core/query-owner.ts#acquireQueryOwner"],
  law: {
    statement:
      "Owners sharing configuration have independent query and mutation caches. Configured success callbacks run and retiring one tenant cannot clear another tenant's data.",
    authority: "ADR 0040 and the independent QueryClient contract.",
    limits:
      "Two successive owners, one key and a native mutation. Provide query callbacks, mutation callbacks, both or neither.",
  },
  histories: { enumerated: [...cacheChoices], states: [...cacheChoices] },
  label: (choice) => choice,
  reached: (choice) => [choice],
  ...effectChecks(
    cacheIsolation,
    (choice: (typeof cacheChoices)[number]) => ({
      observed: {
        default: [],
        query: ["fetched"],
        mutation: ["saved"],
        both: ["fetched", "saved"],
      }[choice],
      isolated: true,
      previous: undefined,
      retained: "next",
      saved: 1,
    }),
    observeOwnerCaches
  ),
  calibrations: [
    corruptObservation(cacheIsolation, "both", {
      name: "cleared the next owner's cache",
      checkpoint: "retained",
      value: undefined,
    }),
  ],
});

const guard = "owner-setup-guard";

const tryDuringRollback = () =>
  Effect.promise(async () => {
    const events: string[] = [];
    const startupError = new Error("setup failed");

    const result = await captureFailure(
      acquireQueryOwner(async (setup) => {
        await setup.acquire(
          () => "client",
          async (client) => {
            events.push(client);

            const outcome = await captureFailure(
              setup.acquire(
                () => {
                  events.push("opened");

                  return "late";
                },
                (late) => {
                  events.push(late);
                }
              )
            );

            if (outcome instanceof Error) {
              events.push(outcome.name);
            }
          }
        );
        throw startupError;
      })
    );

    return { events, original: result === startupError };
  });

oracleProperty({
  owns: [
    "src/core/query-owner.ts#acquire",
    "src/core/query-owner.ts#assertActive",
  ],
  law: {
    statement:
      "Setup rollback retires the owner before running cleanup. A finalizer trying to acquire another resource on that owner must fail before opening it.",
    authority:
      "ADR 0040 rejects new work after retirement. This checks the setup registrar's guard against misuse.",
    limits:
      "A failed setup attempts a reentrant acquisition in its single registered release.",
  },
  histories: { enumerated: ["rollback"], states: ["rollback"] },
  label: (state) => state,
  reached: (state) => [state],
  ...effectChecks(
    guard,
    (_: string) => ({
      events: ["client", "QueryOwnerRetiredError"],
      original: true,
    }),
    tryDuringRollback
  ),
  calibrations: [
    corruptObservation(guard, "rollback", {
      name: "acquired after retirement",
      checkpoint: "events",
      value: ["client", "opened", "late"],
    }),
  ],
});

const settlement = "owner-settlement";
const endings = ["throw", "rejected", "settled"] as const;

type Ending = (typeof endings)[number];

const observeSettlement = (end: Ending) =>
  Effect.promise(async () => {
    const owner = await acquireEmptyOwner();
    const failure = new Error("write failed");

    const fail = (): never => {
      throw failure;
    };

    const reject = Promise.reject.bind(Promise, failure);

    const work = captureFailure(
      owner.runMutation(end === "throw" ? fail : reject)
    );

    if (end === "settled") {
      await work;
    } else if (end === "rejected") {
      await Promise.resolve();
    }

    const result = await captureFailure(owner.dispose());

    return {
      caller: (await work) === failure,
      owner: result instanceof AggregateError && reportedOnce(result, failure),
    };
  });

oracleProperty({
  owns: [
    "src/core/query-owner.ts#track",
    "src/core/query-owner.ts#dispose",
    "src/core/query-owner.ts#drainAcceptedWork",
  ],
  law: {
    statement:
      "Report the rejection of any mutation still pending at the owner boundary, even when its callback threw synchronously. An already settled failure belongs only to its caller.",
    authority:
      "ADR 0040 and the settlement boundary in spec/query_owner.spock.",
    limits:
      "Retire immediately after a synchronous throw, while forwarding a rejected promise, or after awaiting the owner's mutation.",
  },
  histories: { enumerated: [...endings], states: [...endings] },
  label: (end) => end,
  reached: (end) => [end],
  ...effectChecks(
    settlement,
    (end: Ending) => ({ caller: true, owner: end !== "settled" }),
    observeSettlement
  ),
  calibrations: [
    corruptObservation(settlement, "throw", {
      name: "lost the immediate failure",
      checkpoint: "owner",
      value: false,
    }),
  ],
});
