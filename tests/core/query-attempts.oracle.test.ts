import { oracleProperty } from "@tanstack/oracles";
import { CancelledError, hashKey } from "@tanstack/query-core";
import * as Effect from "effect/Effect";

import { configureUtils, skipToken } from "#effect-api-query";
import type { QueryInterceptor } from "#effect-api-query";

import { nextTurn, pauseInterceptor } from "../fixtures/async";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import { makeReadApp } from "../fixtures/query-attempts";
import { acquireEmptyOwner } from "../fixtures/query-owner";

const attempts = "query-interceptor-attempts";

const paths = [
  "bare",
  "plain",
  "retry",
  "early",
  "twice",
  "outer",
  "inner",
  "recover",
] as const;

const histories = paths.flatMap((path) =>
  [true, false].map((tracked) => ({ path, tracked }))
);

type History = (typeof histories)[number];

const expectedAttempt = ({ path }: History) => {
  const cancelled = path === "outer" || path === "inner" || path === "recover";
  const chain = ["outer", "inner"];

  const starts = {
    bare: [],
    plain: chain,
    retry: [...chain, ...chain],
    early: chain,
    twice: chain,
    outer: ["outer"],
    inner: chain,
    recover: chain,
  };

  const requests = {
    bare: 1,
    plain: 1,
    retry: 2,
    early: 0,
    twice: 1,
    outer: 0,
    inner: 0,
    recover: 0,
  };

  const selected = path === "early" ? 17 : 42;
  const failure = path === "twice" ? "duplicate" : undefined;
  const cached = failure === undefined ? selected : undefined;

  return {
    sameKey: true,
    skipped: true,
    starts: starts[path],
    validContext: true,
    abort: cancelled ? ["reason"] : [],
    requests: requests[path],
    outcome: cancelled ? "cancel" : (failure ?? selected),
    cached: cancelled ? 99 : cached,
    frozen: false,
    fetching: 0,
  };
};

const observeAttempt = Effect.fnUntraced(function* observeAttempt({
  path,
  tracked,
}: History) {
  const { get, requests } = yield* makeReadApp(path === "retry");

  const owner = yield* Effect.acquireRelease(
    Effect.promise(acquireEmptyOwner),
    (value) => Effect.promise(value.dispose)
  );

  const { queryClient } = owner;
  const raw = tracked ? owner.trackUtils(get) : get;
  const hold = pauseInterceptor();
  const starts: string[] = [];
  const abort: string[] = [];
  const input = { id: 42 };
  const key = get.queryKey({ input });
  let validContext = true;
  const local = { ...input, name: "local", locale: "en" };
  const recover = path === "recover";

  const around =
    (phase: "outer" | "inner"): QueryInterceptor<typeof get, "query"> =>
    async ({ context, next: execute }) => {
      starts.push(phase);
      validContext &&=
        context.client === queryClient &&
        hashKey(context.queryKey) === hashKey(key) &&
        !context.signal.aborted;

      if (phase === path || (recover && phase === "inner")) {
        await hold.pause();

        try {
          return await execute();
        } catch (error) {
          abort.push(
            context.signal.aborted && error === context.signal.reason
              ? "reason"
              : "other"
          );

          if (recover) {
            return local;
          }

          throw error;
        }
      }

      if (phase === "inner" && path === "early") {
        return { ...local, id: 17 };
      }

      const result = await execute();

      if (phase === "outer" && path === "twice") {
        return await execute();
      }

      return result;
    };

  const configured =
    path === "bare"
      ? raw
      : configureUtils(raw, {
          query: { interceptors: [around("outer"), around("inner")] },
        });

  const options = configured.queryOptions({
    input,
    retry: path === "retry" ? 1 : false,
    retryDelay: 0,
  });

  const run = async () => {
    try {
      const result = await queryClient.query(options);

      return result.id;
    } catch (error) {
      if (error instanceof CancelledError) {
        return "cancel";
      }

      return error instanceof Error && error.message.includes("next only once")
        ? "duplicate"
        : "unexpected";
    }
  };

  const pending = run();

  if (path === "outer" || path === "inner" || recover) {
    yield* nextTurn;
    yield* Effect.promise(async () => {
      await queryClient.cancelQueries({ queryKey: key });
    });
    queryClient.setQueryData(options.queryKey, { ...local, id: 99 });
    hold.resumed.open();
    yield* nextTurn;
  }

  const outcome = yield* Effect.promise(async () => await pending);
  const cached = queryClient.getQueryData(options.queryKey);

  return {
    sameKey: hashKey(key) === hashKey(options.queryKey),
    skipped:
      configured.queryOptions({ input: skipToken }).queryFn === skipToken,
    starts,
    validContext,
    abort,
    requests: requests(),
    outcome,
    cached: cached?.id,
    frozen: cached !== undefined && Object.isFrozen(cached),
    fetching: queryClient.isFetching(),
  };
});

oracleProperty({
  owns: [
    "src/core/attempt.ts#once",
    "src/core/attempt.ts#intercept",
    "src/core/attempt.ts#runAttempt",
    "src/core/attempt.ts#unlessAborted",
    "src/core/attempt.ts#queryAttempt",
  ],
  law: {
    statement:
      "Interceptors wrap each native query attempt in order, preserve the key and skipped function, and can replace the result or start one request. Cancellation while waiting makes next reject with the abort reason. A recovered value cannot overwrite newer data.",
    authority: "ADRs 0027 and 0040 and the query defaults guide.",
    limits:
      "One buffered RPC with two optional interceptors, zero or one retry, and either a tracked or a standalone leaf. Write a newer result before resuming a cancelled attempt.",
  },
  histories: {
    enumerated: histories,
    states: [...paths, "tracked", "standalone"],
  },
  label: ({ path, tracked }) => [path, tracked].join("-"),
  reached: ({ path, tracked }) => [path, tracked ? "tracked" : "standalone"],
  ...effectChecks(attempts, expectedAttempt, observeAttempt),
  calibrations: [
    corruptObservation(attempts, "recover-true", {
      name: "published the resumed value after cancellation",
      checkpoint: "cached",
      value: 42,
    }),
    corruptObservation(attempts, "outer-false", {
      name: "ran an interceptor after cancellation",
      checkpoint: "starts",
      value: ["outer", "inner"],
    }),
    corruptObservation(attempts, "retry-true", {
      name: "ran only one chain for two attempts",
      checkpoint: "starts",
      value: ["outer", "inner"],
    }),
  ],
});
