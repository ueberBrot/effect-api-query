import { CancelledError } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Latch from "effect/Latch";
import * as Stream from "effect/Stream";

import {
  QueryClientOperationError,
  QueryClientService,
} from "#effect-api-query/advanced";

import { makeWatchUtils } from "./effect-rpc";
import { makeQueryClient } from "./query-cache";

export const withQueryClient = Effect.provideServiceEffect(
  QueryClientService,
  makeQueryClient()
);

export const operationOutcome = <A, R>(
  operation: Effect.Effect<A, QueryClientOperationError, R>,
  failure: Error
) =>
  Effect.match(operation, {
    onSuccess: (value) => value,
    onFailure: (error) => {
      if (!(error instanceof QueryClientOperationError)) {
        return "unexpected";
      }

      if (error.cause === failure) {
        return "rejected";
      }

      return error.cause instanceof CancelledError ? "cancelled" : "unexpected";
    },
  });

export const waiterOutcome = <A>(exit: Exit.Exit<A>) => {
  if (Exit.isSuccess(exit)) {
    return exit.value;
  }

  return Exit.hasInterrupts(exit) ? "interrupted" : "unexpected";
};

export const holdSnapshot = Effect.fnUntraced(function* holdSnapshot() {
  const started = yield* Latch.make();
  const cleaned = yield* Latch.make();
  const publish = yield* Latch.make();
  let runs = 0;
  let stops = 0;

  const { watch } = yield* makeWatchUtils(
    () =>
      Stream.suspend(() => {
        runs += 1;
        started.openUnsafe();

        return Stream.fromEffect(Effect.as(publish.await, 3)).pipe(
          Stream.concat(Stream.never),
          Stream.ensuring(
            Effect.sync(() => {
              stops += 1;
              cleaned.openUnsafe();
            })
          )
        );
      }),
    ["snapshot"]
  );

  return {
    watch,
    started: started.await,
    publish: publish.open,
    cleaned: cleaned.await,
    lifetime: () => [runs, stops],
  };
});

export const snapshotCaller = () => {
  const controller = new AbortController();
  const reason = new Error("capture stopped");

  return {
    reason,
    signal: controller.signal,
    abort: () => {
      controller.abort(reason);
    },
  };
};
