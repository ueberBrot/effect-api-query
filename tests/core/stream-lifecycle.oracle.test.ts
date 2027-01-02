import { oracleProperty } from "@tanstack/oracles";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { EffectRpcQueryEmptyStreamError } from "#effect-api-query";

import { makeOptionalWatch } from "../fixtures/effect-rpc";
import {
  effectChecks,
  corruptObservation,
} from "../fixtures/oracle-checkpoints";
import { makeQueryClient, observeExecution } from "../fixtures/query-cache";
import {
  RefetchMode,
  recordPublications,
} from "../fixtures/stream-publications";
import { expectedRefetch, observeRefetch } from "../fixtures/stream-refetch";
import { makeStreamRun } from "../fixtures/stream-run";

const owns = ["src/core/streamed-query.ts#makeStreamQuery"];
const refetch = "stream-refetch-state";

const failedEntry = { previous: 9, incoming: 1, updates: 2 };

const refetches = RefetchMode.literals.flatMap((refetchMode) =>
  [false, true].map((broadcast) => ({
    refetchMode,
    broadcast,
    ...failedEntry,
  }))
);

oracleProperty({
  owns,
  law: {
    statement:
      "Before the first pull, reset clears the previous data, errors, counters, timestamps, fetch metadata and invalidation and reports a pending fetch. Append and replace preserve the refetch state.",
    authority:
      "ADR 0037, ADR 0072 and the initial state in spec/stream_refetch.spock.",
    limits:
      "One failed, invalidated RPC entry with history and structural sharing off, optionally reporting idle during the fetch notification.",
  },
  histories: {
    enumerated: refetches,
    states: [...RefetchMode.literals, "broadcast", "fetching"],
  },
  label: ({ refetchMode, broadcast }) => `${refetchMode}-${broadcast}`,
  reached: ({ refetchMode, broadcast }) => [
    refetchMode,
    broadcast ? "broadcast" : "fetching",
  ],
  ...effectChecks(refetch, expectedRefetch, observeRefetch),
  calibrations: [
    corruptObservation(refetch, "reset-true", {
      name: "reset kept the old error count",
      checkpoint: "before",
      value: {
        ...expectedRefetch({
          ...failedEntry,
          broadcast: true,
          refetchMode: "reset",
        }).before,
        errorUpdateCount: 2,
      },
    }),
  ],
});

const live = "live-empty-or-absent";
const endings = ["empty", "undefined", "cancel"] as const;

const snapshots = endings.flatMap((ending) =>
  [false, true].flatMap((seeded) =>
    [false, true].map((coalesced) => ({ ending, seeded, coalesced }))
  )
);

type Snapshot = (typeof snapshots)[number];

const observeSnapshot = Effect.fnUntraced(function* observeSnapshot({
  ending,
  seeded,
  coalesced,
}: Snapshot) {
  const client = yield* makeQueryClient();

  const watch = yield* makeOptionalWatch(() => {
    if (ending === "cancel") {
      void client.cancelQueries();
    }

    return ending === "undefined" ? Stream.succeed(undefined) : Stream.empty;
  });

  const options = watch.liveOptions({ coalesceMs: coalesced ? 50 : undefined });

  if (seeded) {
    client.setQueryData(options.queryKey, 9);
  }

  let clears = 0;

  const stop = client.getQueryCache().subscribe((event) => {
    if (
      event.type === "updated" &&
      event.action.type === "setState" &&
      event.query.state.fetchStatus === "fetching" &&
      event.action.state.fetchFailureCount === 0
    ) {
      clears += 1;
    }
  });

  const result = yield* Effect.promise(
    async () => await observeExecution(client, options)
  ).pipe(Effect.ensuring(Effect.sync(stop)));

  const outcome =
    result instanceof EffectRpcQueryEmptyStreamError ? result._tag : result;

  return { outcome, cached: client.getQueryData(options.queryKey), clears };
});

const expectedSnapshot = ({ ending, seeded }: Snapshot) => {
  const previous = seeded ? 9 : undefined;
  const cached = ending === "undefined" ? null : previous;

  return {
    outcome:
      ending === "empty" ? "EffectRpcQueryEmptyStreamError" : (cached ?? null),
    cached,
    clears: 0,
  };
};

oracleProperty({
  owns: [...owns, "src/core/streamed-query.ts#clearFailures"],
  law: {
    statement:
      "An empty live stream fails while retaining the snapshot. An explicit undefined snapshot publishes null. A healthy publication sends no failure reset. Cancellation before emission preserves the cache and the underlying execution returns its last snapshot or null.",
    authority: "ADR 0037, ADR 0072 and the live stream glossary.",
    limits:
      "Cold and seeded RPC live views with zero or one emission. Observe the query function before Query Core applies cancellation.",
  },
  histories: {
    enumerated: snapshots,
    states: [...endings, "cold", "seeded", "coalesced", "immediate"],
  },
  label: ({ ending, seeded, coalesced }) => `${ending}-${seeded}-${coalesced}`,
  reached: ({ ending, seeded, coalesced }) => [
    ending,
    seeded ? "seeded" : "cold",
    coalesced ? "coalesced" : "immediate",
  ],
  ...effectChecks(live, expectedSnapshot, observeSnapshot),
  calibrations: [
    corruptObservation(live, "empty-true-false", {
      name: "an empty live refetch erased the snapshot",
      checkpoint: "cached",
      value: null,
    }),
  ],
});

const retry = "stream-retry-publication";
const views = [...RefetchMode.literals, "live"] as const;
const stops = ["continue", "cancelBefore", "cancelOnClear"] as const;
const retries = views.flatMap((view) => stops.map((stop) => ({ view, stop })));

type Retry = (typeof retries)[number];

const observeRetry = Effect.fnUntraced(function* observeRetry({
  view,
  stop,
}: Retry) {
  let attempts = 0;

  const source: Stream.Stream<number> = Stream.suspend(() => {
    attempts += 1;

    if (attempts === 1) {
      return Stream.die("offline");
    }

    if (stop === "cancelBefore") {
      void query.cancel();
    }

    return Stream.succeed(1);
  });

  const { client, watch, prepare } = yield* makeStreamRun(source);
  const options = { retry: 1, retryDelay: 0 };

  const query =
    view === "live"
      ? prepare(watch.liveOptions(options))
      : prepare(
          watch.streamedOptions({ ...options, refetchMode: view, maxChunks: 2 })
        );

  client.setQueryData(query.queryKey, view === "live" ? 9 : [9]);
  const writes = recordPublications(client);
  const cleared: unknown[] = [];
  let failed = false;

  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated") {
      return;
    }

    const { fetchFailureCount } = event.query.state;

    const recovered = failed && fetchFailureCount === 0;
    failed = fetchFailureCount > 0;

    if (recovered) {
      cleared.push({
        data: query.read(),
        reasonCleared: event.query.state.fetchFailureReason === null,
      });

      if (stop === "cancelOnClear") {
        void client.cancelQueries();
      }
    }
  });

  try {
    const { outcome } = yield* Effect.promise(query.start);

    return {
      attempts,
      cleared,
      publications: writes.publications,
      outcome,
      cached: query.read(),
    };
  } finally {
    unsubscribe();
    writes.stop();
  }
});

const expectedRetry = ({ view, stop }: Retry) => {
  const seed = view === "live" ? 9 : [9];
  const before = view === "reset" ? undefined : seed;
  const success = { live: 1, append: [9, 1], reset: [1], replace: [1] }[view];

  const cached = {
    continue: success,
    cancelOnClear: seed,
    cancelBefore: before,
  }[stop];

  return {
    attempts: 2,
    cleared:
      stop === "cancelBefore" ? [] : [{ data: before, reasonCleared: true }],
    publications: stop === "continue" ? [success] : [],
    outcome: stop === "cancelBefore" ? "cancel" : cached,
    cached,
  };
};

oracleProperty({
  owns: [...owns, "src/core/streamed-query.ts#clearFailures"],
  law: {
    statement:
      "On retry, clear the prior failure before publishing. A cancelled attempt may neither clear the failure nor publish. Cancellation with rollback from the clear notification must restore the seed without a later publication.",
    authority: "ADR 0037 and ADR 0072, retry and cancellation.",
    limits:
      "One failed RPC attempt followed by a single value. Cancel without rollback before the value, or with rollback on the failure reset.",
  },
  histories: { enumerated: retries, states: [...views, ...stops] },
  label: ({ view, stop }) => `${view}-${stop}`,
  reached: ({ view, stop }) => [view, stop],
  ...effectChecks(retry, expectedRetry, observeRetry),
  calibrations: [
    corruptObservation(retry, "append-cancelOnClear", {
      name: "retry published after observer rollback",
      checkpoint: "publications",
      value: [[9, 1]],
    }),
  ],
});
