import { oracleProperty } from "@tanstack/oracles";
import * as Effect from "effect/Effect";

import { queryEffects, QueryClientService } from "#effect-api-query/advanced";

import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import { operationOutcome, withQueryClient } from "../fixtures/query-operation";

const id = "query-effects-fetch";

const operations = [
  "query",
  "infiniteQuery",
  "prefetch",
  "prefetchInfinite",
] as const;

const seeds = ["cold", "fresh", "invalid", "static"] as const;
const outcomes = ["success", "request", "selector"] as const;

const histories = operations.flatMap((operation) =>
  seeds.flatMap((seed) =>
    outcomes.map((outcome) => ({ operation, seed, outcome }))
  )
);

type History = (typeof histories)[number];

const firstPage = () => ({ pages: [9], pageParams: [1] });

const expectedFetch = ({ operation, seed, outcome }: History) => {
  const { warm, paged } = {
    query: { warm: false, paged: false },
    infiniteQuery: { warm: false, paged: true },
    prefetch: { warm: true, paged: false },
    prefetchInfinite: { warm: true, paged: true },
  }[operation];

  const fetch = seed === "cold" || seed === "invalid";
  const failed = fetch && outcome === "request";
  const previous = paged ? firstPage() : 9;
  const next = paged ? { pages: [10, 20], pageParams: [1, 2] } : 10;
  const selected = paged ? "10/20" : "10";
  let data = seed === "cold" ? undefined : previous;

  if (fetch && !failed) {
    data = next;
  }

  const requests = fetch ? [1] : [];

  if (paged && fetch && !failed) {
    requests.push(2);
  }

  const success = fetch ? selected : "9";
  const answer = failed || outcome === "selector" ? "rejected" : success;

  return {
    requests,
    result: warm ? undefined : answer,
    data,
    stale: failed || seed === "static",
    status: failed ? "error" : "success",
    sameError: failed,
  };
};

const observeFetch = Effect.fnUntraced(function* observeFetch({
  operation,
  seed,
  outcome,
}: History) {
  const client = yield* QueryClientService;
  const key = ["directory", operation];
  const failure = new Error("unavailable");
  const requests: number[] = [];

  const request = (page: number) => {
    requests.push(page);

    if (outcome === "request") {
      throw failure;
    }

    return 10 * page;
  };

  const select = (values: readonly number[]) => {
    if (outcome === "selector") {
      throw failure;
    }

    return values.join("/");
  };

  const common = {
    queryKey: key,
    retry: false,
    staleTime: seed === "static" ? ("static" as const) : Infinity,
  };

  const one = Object.freeze({
    ...common,
    queryFn: () => request(1),
    select: (value: number) => select([value]),
  });

  const multiple = Object.freeze({
    ...common,
    queryFn: ({ pageParam }: { pageParam: number }) => request(pageParam),
    initialPageParam: 1,
    pages: 2,
    getNextPageParam: (_last: number, _all: readonly number[], page: number) =>
      page + 1,
    select: (data: { pages: number[] }) => select(data.pages),
  });

  const program = {
    query: () => operationOutcome(queryEffects.query(one), failure),
    infiniteQuery: () =>
      operationOutcome(queryEffects.infiniteQuery(multiple), failure),
    prefetch: () => operationOutcome(queryEffects.prefetch(one), failure),
    prefetchInfinite: () =>
      operationOutcome(queryEffects.prefetchInfinite(multiple), failure),
  }[operation]();

  if (seed !== "cold") {
    client.setQueryData(
      key,
      operation === "query" || operation === "prefetch" ? 9 : firstPage()
    );

    if (seed !== "fresh") {
      yield* Effect.promise(async () => {
        await client.invalidateQueries({ queryKey: key, refetchType: "none" });
      });
    }
  }

  const result = yield* program;

  const state = client.getQueryState(key);

  return {
    requests,
    result,
    data: client.getQueryData(key),
    stale: state?.isInvalidated,
    status: state?.status,
    sameError: state?.error === failure,
  };
}, withQueryClient);

oracleProperty({
  owns: [
    "src/core/query-effects.ts#queryEffects",
    "src/core/query-effects.ts#query",
    "src/core/query-effects.ts#infiniteQuery",
    "src/core/query-effects.ts#prefetch",
    "src/core/query-effects.ts#prefetchInfinite",
    "src/core/query-effects.ts#wait",
    "src/core/query-effects.ts#wrapError",
  ],
  law: {
    statement:
      "Query effects decide freshness at execution. Fetch only missing or stale data, select the reply and retain the unselected data and page parameters. A failing selector leaves successful data in the cache. Wrap the original failure for reads and discard the outcome of prefetch.",
    authority: "ADR 0052 and the QueryClient operations guide.",
    limits:
      "Frozen options for a single request or two pages. Before running the Effect, seed the native client with nothing, a fresh value, an invalidated value or invalidated static data.",
  },
  histories: {
    enumerated: histories,
    states: [...operations, ...seeds, ...outcomes],
  },
  label: ({ operation, seed, outcome }) => [operation, seed, outcome].join("-"),
  reached: ({ operation, seed, outcome }) => [operation, seed, outcome],
  ...effectChecks(id, expectedFetch, observeFetch),
  calibrations: [
    corruptObservation(id, "query-static-success", {
      name: "refetched static data",
      checkpoint: "requests",
      value: [1],
    }),
    corruptObservation(id, "infiniteQuery-cold-success", {
      name: "cached the selected value",
      checkpoint: "data",
      value: "10/20",
    }),
    corruptObservation(id, "prefetchInfinite-invalid-request", {
      name: "propagated a prefetch failure",
      checkpoint: "result",
      value: "rejected",
    }),
  ],
});
