import { oracleProperty } from "@tanstack/oracles";
import { CancelledError, InfiniteQueryObserver } from "@tanstack/query-core";
import type {
  QueryPersister,
  QueryFunction,
  QueryKey,
  QueryFunctionContext,
} from "@tanstack/query-core";
import * as Effect from "effect/Effect";

import { configureUtils } from "#effect-api-query";

import { sparseArray } from "../fixtures/array-values";
import { captureFailure, nextTurn, pauseInterceptor } from "../fixtures/async";
import { makeRead } from "../fixtures/decoded-sharing";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import { makeQueryClient } from "../fixtures/query-cache";

const id = "sharing-fetch-lifetime";

const paths = [
  "one",
  "cancel",
  "direct",
  "all",
  "second",
  "abort",
  "cursor",
  "cursor-write",
  "cursor-stop",
  "cursor-throw",
  "persist-write",
  "persist-throw",
  "persist-pages",
  "persist-cursor",
  "evicted",
  "extend",
  "restored",
  "empty",
  "sparse",
  "sync",
  "during",
  "nested",
  "object-first",
  "object-last",
  "run-twice",
  "first-result",
  "persister-error",
] as const;

const histories = paths.flatMap((path) =>
  ["client", "prefix"].map((scope) => ({ path, scope }))
);

type History = (typeof histories)[number];

const model = ({ path }: History) => {
  const successful = [
    "one",
    "all",
    "extend",
    "cursor-write",
    "cursor-stop",
    "persist-write",
    "persist-pages",
    "persist-cursor",
    "evicted",
    "during",
    "nested",
    "object-first",
    "object-last",
    "run-twice",
    "first-result",
  ].includes(path);

  const cancelled = path === "cancel" || path === "abort";
  const outcome = cancelled ? "cancel" : "success";
  const calls = successful ? 1 : 0;

  const callback =
    path.startsWith("cursor-") || path.startsWith("persist-") ? [0] : [];

  if (path === "persist-cursor") {
    callback.push(0);
  }

  return {
    outcome: [
      "second",
      "cursor",
      "persister-error",
      "persist-throw",
      "cursor-throw",
    ].includes(path)
      ? "failure"
      : outcome,
    pending: ["during", "run-twice"].includes(path) ? 0 : undefined,
    callback,
    published: calls,
    writes: [calls, calls],
    fetching: 0,
  };
};

const observe = Effect.fnUntraced(function* observe({ path, scope }: History) {
  const client = yield* makeQueryClient();
  const shared = { id: 2 };
  const get = yield* makeRead(shared);
  const failure = new Error("no more pages");
  const hold = pauseInterceptor();
  let started = 0;
  let calls = 0;
  const callback: number[] = [];

  const sharing = <A>(_: A | undefined, data: A) => {
    calls += 1;

    if (calls === 1 && path === "nested") {
      write();
    }

    return data;
  };

  if (scope === "prefix") {
    client.setQueryDefaults(get.key(), { structuralSharing: sharing });
  } else {
    client.setDefaultOptions({ queries: { structuralSharing: sharing } });
  }

  const persist = async <A, K extends QueryKey>(
    execute: QueryFunction<A, K, unknown>,
    context: QueryFunctionContext<K>
  ) => {
    const firstPage = {
      ...context,
      pageParam: 1,
      direction: "forward",
    } as const;

    const data = await execute(firstPage);

    callback.push(write());

    if (path === "persist-throw") {
      throw failure;
    }

    return data;
  };

  const leaf = configureUtils(get, {
    query: {
      ...((path === "persist-write" || path === "persist-throw") && {
        persister: persist,
      }),
      interceptors: [
        async () => {
          started += 1;

          if (path === "cancel" || started === 2) {
            await hold.pause();
          }

          return started === 1 ? shared : { id: 4 };
        },
      ],
    },
    infinite: {
      ...((path === "persist-pages" || path === "persist-cursor") && {
        persister: persist,
      }),
      interceptors: [
        async ({ context }) => {
          if (context.pageParam === 1) {
            return path === "object-last" ? 3 : shared;
          }

          await hold.pause();

          if (path === "second") {
            throw failure;
          }

          return path === "object-first" ? 3 : { id: 3 };
        },
      ],
    },
  });

  const one = leaf.queryOptions({
    retry: false,
    ...(path === "sync" && { persister: () => ({ id: 5 }) }),
  });

  const pages = leaf.infiniteOptions({
    initialPageParam: 1,
    getNextPageParam: () => {
      if (path.startsWith("cursor-") || path === "persist-cursor") {
        callback.push(write());
      }

      if (path === "cursor" || path === "cursor-throw") {
        throw failure;
      }

      return path === "cursor-stop" ? null : 2;
    },
    maxPages: path === "evicted" ? 1 : 2,
    retry: false,
  });

  const persisted = [
    "run-twice",
    "first-result",
    "persister-error",
    "restored",
    "empty",
    "sparse",
  ].includes(path);

  const single =
    persisted ||
    [
      "one",
      "sync",
      "cancel",
      "direct",
      "persist-write",
      "persist-throw",
    ].includes(path);

  const queryKey = single ? one.queryKey : pages.queryKey;

  const write = (): number => {
    if (single) {
      client.setQueryData(one.queryKey, shared);
    } else {
      client.setQueryData(pages.queryKey, { pages: [shared], pageParams: [1] });
    }

    return calls;
  };

  const run = async () => {
    if (path === "direct") {
      client.getQueryCache().build(client, one);

      return await one.queryFn({
        client,
        queryKey: one.queryKey,
        signal: new AbortController().signal,
        meta: undefined,
      });
    }

    if (path === "extend") {
      const observer = new InfiniteQueryObserver(client, {
        ...pages,
        initialData: { pages: [{ id: 0 }], pageParams: [1] },
      });

      const result = await observer.fetchNextPage({ throwOnError: true });

      return result.data;
    }

    if (persisted) {
      const persister: QueryPersister<unknown, typeof one.queryKey> = async (
        execute,
        context
      ) => {
        const first = await execute(context);

        if (path === "sparse") {
          return { pages: sparseArray(), pageParams: [1, 2] };
        }

        if (path === "empty") {
          return null;
        }

        if (path === "restored") {
          return { id: 5 };
        }

        if (path === "persister-error") {
          throw failure;
        }

        const second = await execute(context);

        return path === "first-result" ? first : second;
      };

      return await client.query({ ...one, persister });
    }

    if (single) {
      return await client.query(one);
    }

    return await client.infiniteQuery({ ...pages, pages: 2 });
  };

  const pending = captureFailure(run());
  yield* nextTurn;
  const early = path === "during" || path === "run-twice" ? write() : undefined;

  if (path === "cancel" || path === "abort") {
    yield* Effect.promise(async () => {
      await client.cancelQueries({ queryKey });
    });
  }

  hold.resumed.open();
  const result = yield* Effect.promise(async () => await pending);
  yield* nextTurn;
  const outcome = result instanceof CancelledError ? "cancel" : "success";

  if (result instanceof Error && result !== failure && outcome !== "cancel") {
    throw result;
  }

  return {
    outcome: result === failure ? "failure" : outcome,
    pending: early,
    callback,
    published: calls,
    writes: [write(), write()],
    fetching: client.isFetching(),
  };
});

oracleProperty({
  owns: [
    "src/core/fetched-policy.ts#availableFetch",
    "src/core/fetched-policy.ts#guardCursor",
    "src/core/fetched-policy.ts#guardPersister",
    "src/core/fetched-policy.ts#protectWrites",
    "src/core/fetched-policy.ts#beginAttempt",
    "src/core/fetched-policy.ts#markFetched",
    "src/core/fetched-policy.ts#pagePolicy",
    "src/core/container-sharing.ts#ownDataProperty",
    "src/core/fetched-policy.ts#takeFetchedPolicy",
    "src/core/decoded-sharing.ts#shareFetchedData",
    "src/core/decoded-sharing.ts#withDecodedSharing",
    "src/core/attempt.ts#queryAttempt",
  ],
  law: {
    statement:
      "Only publishing a completed fetch uses the QueryClient sharing default. Reusing a response or a page in a manual cache write cannot consume a pending or abandoned result, even after cancellation, failure or eviction.",
    authority: "ADR 0067 and Share Decoded Values, Turn it off.",
    limits:
      "RPC results, mixed pages, repeated persister calls and direct execution on an idle entry. Reuse an object during a pending read, inside pagination, persistence and sharing callbacks, or after settlement.",
  },
  histories: { enumerated: histories, states: [...paths, "client", "prefix"] },
  label: ({ path, scope }) => [path, scope].join("-"),
  reached: ({ path, scope }) => [path, scope],
  ...effectChecks(id, model, observe),
  calibrations: [
    corruptObservation(id, "cancel-prefix", {
      name: "reused a cancelled result",
      checkpoint: "writes",
      value: [1, 1],
    }),
    corruptObservation(id, "during-client", {
      name: "shared the partial page",
      checkpoint: "pending",
      value: 1,
    }),
    corruptObservation(id, "persist-write-client", {
      name: "applied sharing inside the persister",
      checkpoint: "callback",
      value: [1],
    }),
    corruptObservation(id, "evicted-client", {
      name: "skipped the completed fetch",
      checkpoint: "published",
      value: 0,
    }),
  ],
});
