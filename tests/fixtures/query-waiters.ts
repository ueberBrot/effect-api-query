import { CancelledError } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";

import { queryEffects, QueryClientService } from "#effect-api-query/advanced";

import { nextTurn } from "./async";
import {
  holdRefetch,
  observeActiveEntry,
  startSharedFetch,
} from "./query-cache";
import { operationOutcome, withQueryClient } from "./query-operation";

export const WaitOperation = Schema.Literals([
  "query",
  "prefetch",
  "invalidate",
  "refetch",
  "reset",
]);

export const Finish = Schema.Literals([
  "complete",
  "interrupt",
  "reject",
  "silent",
  "cancel",
  "discard",
]);

export const WaitHistory = Schema.Struct({
  operation: WaitOperation,
  ending: Finish,
  interrupted: Schema.Array(Schema.Boolean).check(Schema.isMaxLength(6)),
});

export const expectedWaiters = ({
  operation,
  ending,
  interrupted,
}: typeof WaitHistory.Type) => {
  const restored = operation === "reset" ? undefined : 1;

  const before = {
    data: restored,
    status: restored === undefined ? "pending" : "success",
    stale: operation === "invalidate",
    error: null,
  };

  const failed = ending === "reject" || ending === "silent";
  const cancelled = ending === "cancel" || ending === "discard";
  const stopped = ending === "discard" || (cancelled && restored === undefined);
  const thrown = failed ? "rejected" : "cancelled";
  const value = cancelled ? restored : 2;
  const reply = failed || stopped ? thrown : value;

  const rejectFirst =
    operation !== "prefetch" && (failed || stopped) && ending !== "silent";

  const refetch = rejectFirst ? thrown : undefined;
  const caller = operation === "query" ? reply : refetch;

  const settled = () => {
    if (ending === "cancel") {
      return before;
    }

    if (failed || stopped) {
      return { data: restored, status: "error", stale: true, error: thrown };
    }

    return { data: 2, status: "success", stale: false, error: null };
  };

  return {
    before,
    waiting: cancelled ? [0, 1] : [1, 2],
    first: ending === "interrupt" ? "interrupted" : caller,
    joined: interrupted.map((stop) => (stop ? "interrupted" : reply)),
    after: settled(),
    calls: 1,
    cancelled,
    remaining: [0, 1],
    sibling: [false, 5],
  };
};

const result = <A>(exit: Exit.Exit<A>) => {
  if (Exit.isSuccess(exit)) {
    return exit.value;
  }

  return Exit.hasInterrupts(exit) ? "interrupted" : "unexpected";
};

export const observeWaiters = Effect.fnUntraced(
  function* observeWaiters({
    operation,
    ending,
    interrupted,
  }: typeof WaitHistory.Type) {
    const client = yield* QueryClientService;
    const queryKey = ["directory", 1];
    const filter = { queryKey, exact: true };
    const held = holdRefetch(client, queryKey);
    yield* observeActiveEntry(client, queryKey);
    const other = startSharedFetch(client, ["directory", 2]);
    const failure = new Error("request failed");

    const snapshot = () => {
      const state = client.getQueryState(queryKey);
      const error = state?.error;
      const cause = error instanceof CancelledError ? "cancelled" : error;

      return {
        data: state?.data,
        status: state?.status,
        stale: state?.isInvalidated,
        error: error === failure ? "rejected" : cause,
      };
    };

    const counts = Effect.all([
      queryEffects.isFetching(filter),
      queryEffects.isFetching(),
    ]);

    const options = { queryKey, staleTime: 0 };
    const read = operationOutcome(queryEffects.query<number>(options), failure);

    const run = () => {
      if (operation === "query") {
        return read;
      }

      if (operation === "prefetch") {
        return queryEffects.prefetch(options);
      }

      return operationOutcome(
        queryEffects[operation](filter, {
          throwOnError: ending !== "silent",
        }),
        failure
      );
    };

    const first = yield* Effect.forkChild(run(), { startImmediately: true });
    yield* held.started;

    const joined = yield* Effect.forkChild(read, {
      startImmediately: true,
    }).pipe(Effect.replicateEffect(interrupted.length));

    yield* nextTurn;
    const before = snapshot();

    if (ending === "interrupt") {
      yield* Fiber.interrupt(first);
    }

    yield* Fiber.interruptAll(
      joined.filter((_, index) => interrupted[index] === true)
    );

    if (ending === "cancel" || ending === "discard") {
      yield* queryEffects.cancel(filter, { revert: ending === "cancel" });
    }

    const waiting = yield* counts;

    yield* ending === "reject" || ending === "silent"
      ? held.fail(failure)
      : held.finish;

    const initial = yield* Fiber.await(first);
    const replies = yield* Fiber.awaitAll(joined);
    yield* nextTurn;
    const remaining = yield* counts;
    const after = snapshot();
    other.complete();
    const sibling = yield* Effect.promise(async () => await other.running);

    return {
      before,
      waiting,
      first: result(initial),
      joined: replies.map(result),
      after,
      calls: held.calls(),
      cancelled: held.cancelled(),
      remaining,
      sibling: [other.cancelled(), sibling],
    };
  },
  Effect.orDie,
  withQueryClient
);
