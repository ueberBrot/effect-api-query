import { oracleProperty } from "@tanstack/oracles";
import { noop, onlineManager, QueryObserver } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Record from "effect/Record";

import { nextTurn } from "../fixtures/async";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import { startSharedFetch, observeIdleEntry } from "../fixtures/query-cache";
import {
  holdRefetch,
  makeReactivityTest,
  startFlush,
} from "../fixtures/reactivity";
import {
  Errors,
  expectedRefetches,
  Last,
  observeRefetches,
  Selection,
} from "../fixtures/reactivity-refetch";

const refetches = "reactivity-refetch-failures";

oracleProperty({
  owns: [
    "src/core/reactivity-invalidation.ts#bindReactivityInvalidation",
    "src/core/reactivity-invalidation.ts#runBinding",
    "src/core/reactivity-invalidation.ts#runConcurrently",
    "src/core/reactivity-invalidation.ts#reportFailure",
    "src/core/reactivity-invalidation.ts#invalidateFilter",
    "src/core/reactivity-invalidation.ts#invalidateQueries",
  ],
  law: {
    statement:
      "A failed refetch reports its native error according to the binding options. A flush before or after that error waits for the other refetch to settle, even after scope closure. Independent work can continue.",
    authority:
      "ADR 0053, the query effects guide and the running-pass and flush rules in reactivity_invalidation.spock.",
    limits:
      "Two seeded queries match one prefix, one predicate, two filters or two bindings. Reject the first, then resolve or reject the second. An unrelated query stays in flight.",
  },
  histories: {
    enumerated: Selection.literals.flatMap((selection) =>
      Errors.literals.flatMap((errors) =>
        Last.literals.map((last) => ({ selection, errors, last }))
      )
    ),
    states: [...Selection.literals, ...Errors.literals, ...Last.literals],
  },
  label: ({ selection, errors, last }) => [selection, errors, last].join("-"),
  reached: ({ selection, errors, last }) => [selection, errors, last],
  ...effectChecks(refetches, expectedRefetches, observeRefetches),
  calibrations: [
    corruptObservation(refetches, "prefix-inherit-success", {
      name: "flush returned with a sibling running",
      checkpoint: "early",
      value: { waiters: [true, true], failures: ["first"], fetching: 1 },
    }),
    corruptObservation(refetches, "bindings-enable-failure", {
      name: "lost the second filter failure",
      checkpoint: "late",
      value: { waiters: [true, true], failures: ["first"], fetching: 0 },
    }),
    corruptObservation(refetches, "predicate-disable-close", {
      name: "reran the predicate to find pending work",
      checkpoint: "predicates",
      value: 9,
    }),
  ],
});

const ignored = "reactivity-skipped-fetches";
const excluded = ["disabled", "paused", "nested", "changed", "later"] as const;

type Excluded = (typeof excluded)[number];

const observeExcluded = Effect.fnUntraced(function* observeExcluded(
  kind: Excluded
) {
  const { bind, queryClient, reactivity } = yield* makeReactivityTest();
  const online = onlineManager.isOnline();
  const queryKey = ["users", 2];
  const unrelated = () => startSharedFetch(queryClient, queryKey);
  let outside: ReturnType<typeof startSharedFetch> | undefined;
  let stop: () => void = noop;
  const failure = new Error("first failed");
  const failures: boolean[] = [];

  queryClient.setQueryDefaults(["users"], { networkMode: "always" });

  const first = holdRefetch(queryClient, ["users", 1], {
    start: () => {
      if (kind === "nested" || kind === "changed") {
        outside = unrelated();
      }
    },
    finish: noop,
  });

  const bridge = yield* bind(
    [
      {
        keys: ["users:1"],
        filter: {
          queryKey: ["users"],
          refetchType: "all",
          predicate: (query) => {
            if (query.queryKey[1] === 2) {
              return kind === "changed"
                ? !query.state.isInvalidated
                : kind !== "nested";
            }

            return true;
          },
        },
        options: { throwOnError: true },
      },
    ],
    {
      onError: (error) => {
        failures.push(error === failure);

        if (kind === "later") {
          outside = unrelated();
        }
      },
    }
  );

  try {
    if (kind === "disabled") {
      stop = observeIdleEntry(queryClient, queryKey);
      outside = unrelated();
    } else if (kind === "nested" || kind === "changed") {
      queryClient.setQueryData(queryKey, 1);
    } else if (kind === "paused") {
      queryClient.setQueryDefaults(queryKey, {
        networkMode: "online",
        queryFn: () => 5,
      });
      queryClient.setQueryData(queryKey, 1);
      onlineManager.setOnline(false);
    }

    reactivity.invalidateUnsafe(["users:1"]);
    const waiter = yield* startFlush(bridge.flush);
    yield* nextTurn;
    yield* first.fail(failure);
    yield* nextTurn;

    return {
      returned: waiter.pollUnsafe() !== undefined,
      failures,
      other: queryClient.getQueryState(queryKey)?.fetchStatus,
    };
  } finally {
    onlineManager.setOnline(online);
    outside?.complete();
    yield* Effect.promise(async () => {
      await outside?.running;
      await queryClient.cancelQueries({ queryKey });
    });
    stop();
  }
});

oracleProperty({
  owns: [
    "src/core/reactivity-invalidation.ts#invalidateQueries",
    "src/core/reactivity-invalidation.ts#invalidateFilter",
  ],
  law: {
    statement:
      "A failed refetch cannot make flush wait for disabled observers' existing work, initially paused queries, excluded fetches started by a query function or new fetches started by the reporter.",
    authority:
      "ADR 0053, the query effects guide and QueryClient.refetchQueries.",
    limits:
      "One failing fetch and independent work under the same prefix. A predicate can exclude a key on both passes or only once the key becomes stale.",
  },
  histories: { enumerated: excluded, states: excluded },
  label: (kind) => kind,
  reached: (kind) => [kind],
  ...effectChecks(
    ignored,
    (kind: Excluded) => ({
      returned: true,
      failures: [true],
      other: kind === "paused" ? "paused" : "fetching",
    }),
    observeExcluded
  ),
  calibrations: [
    corruptObservation(ignored, "disabled", {
      name: "waited on a disabled observer",
      checkpoint: "returned",
      value: false,
    }),
  ],
});

const targeting = "reactivity-refetch-types";

const policies = {
  default: { filter: {}, calls: [1, 0], stale: [false, true] },
  active: { filter: { type: "active" }, calls: [1, 0], stale: [false, false] },
  inactive: {
    filter: { type: "inactive" },
    calls: [0, 1],
    stale: [false, false],
  },
  all: { filter: { type: "all" }, calls: [1, 1], stale: [false, false] },
  override: {
    filter: { type: "all", refetchType: "inactive" },
    calls: [0, 1],
    stale: [true, false],
  },
  reverse: {
    filter: { type: "inactive", refetchType: "active" },
    calls: [1, 0],
    stale: [false, true],
  },
  none: { filter: { refetchType: "none" }, calls: [0, 0], stale: [true, true] },
} as const;

type Policy = keyof typeof policies;

const observeTargeting = Effect.fnUntraced(function* observeTargeting(
  policy: Policy
) {
  const { bind, queryClient, reactivity } = yield* makeReactivityTest();
  const active = ["users", 1];
  const keys = [active, ["users", 2], ["unrelated"]];
  const calls = new Map<(string | number)[], number>();

  for (const queryKey of keys) {
    queryClient.setQueryDefaults(queryKey, {
      staleTime: Infinity,
      queryFn: () => {
        calls.set(queryKey, (calls.get(queryKey) ?? 0) + 1);

        return 2;
      },
    });
    queryClient.setQueryData(queryKey, 1);
  }

  yield* Effect.acquireRelease(
    Effect.sync(() =>
      new QueryObserver(queryClient, { queryKey: active }).subscribe(noop)
    ),
    (stop) => Effect.sync(stop)
  );
  const filter = { ...policies[policy].filter };

  if (policy === "none") {
    Object.setPrototypeOf(filter, { queryKey: ["users"] });
  } else {
    Object.assign(filter, { queryKey: ["users"] });
  }

  const bridge = yield* bind([
    { keys: ["users:1"], filter, options: { throwOnError: true } },
  ]);

  reactivity.invalidateUnsafe(["users:1"]);
  yield* bridge.flush;

  return {
    calls: keys.map((key) => calls.get(key) ?? 0),
    stale: keys.map((key) => queryClient.getQueryState(key)?.isInvalidated),
  };
});

oracleProperty({
  owns: ["src/core/reactivity-invalidation.ts#invalidateQueries"],
  law: {
    statement:
      "Invalidate by type, then refetch by refetchType, falling back to type and then active. The none option leaves all matches stale. Respect the prefix in each phase.",
    authority: "ADR 0053 and QueryClient.invalidateQueries filter semantics.",
    limits:
      "One observer, one inactive sibling, one foreign prefix. Use an inherited key when refetching is disabled.",
  },
  histories: { enumerated: Record.keys(policies) },
  label: (policy) => policy,
  ...effectChecks(
    targeting,
    (policy: Policy) => ({
      calls: [...policies[policy].calls, 0],
      stale: [...policies[policy].stale, false],
    }),
    observeTargeting
  ),
  calibrations: [
    corruptObservation(targeting, "default", {
      name: "duplicated the active fetch",
      checkpoint: "calls",
      value: [2, 0, 0],
    }),
    corruptObservation(targeting, "none", {
      name: "ignored the inherited key",
      checkpoint: "stale",
      value: [true, true, true],
    }),
  ],
});
