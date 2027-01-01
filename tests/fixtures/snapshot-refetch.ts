import { setImmediate } from "node:timers/promises";

import {
  CancelledError,
  onlineManager,
  QueryCache,
} from "@tanstack/query-core";
import type {
  QueryFunction,
  QueryFunctionContext,
  QueryOptions,
} from "@tanstack/query-core";
import * as Effect from "effect/Effect";

import { fetchStreamSnapshot } from "#effect-api-query/advanced";

import { captureFailure, gate } from "./async";
import { makeQueryClient } from "./query-cache";

export const runDirectly = async (
  run: QueryFunction<number, string[]>,
  context: QueryFunctionContext<string[]>
) => await run(context);

export const replacementEvents = [
  "cancel",
  "remove",
  "publish",
  "finish",
  "fail",
  "reconnect",
  "paused",
] as const;

export interface Replacement {
  readonly event: (typeof replacementEvents)[number];
  readonly persisted: boolean;
  readonly selected: boolean;
}

const select = (value: number) => value + 10;

const restored = (same: boolean) => (same ? "original" : "other");

const inspectCallbacks = (
  options: QueryOptions<number>,
  queryFn: QueryFunction<number, string[]>,
  replacement: QueryFunction<number, string[]>
) => ({
  query: Object.is(options.queryFn, replacement)
    ? "new"
    : restored(Object.is(options.queryFn, queryFn)),
  persister: Object.hasOwn(options, "persister")
    ? restored(Object.is(options.persister, runDirectly))
    : "absent",
  select: "select" in options ? restored(options.select === select) : "absent",
});

export const onQueryResult = (cache: QueryCache, receive: () => void) =>
  cache.subscribe((event) => {
    if (
      event.type === "updated" &&
      (event.action.type === "success" || event.action.type === "error")
    ) {
      receive();
    }
  });

export const observeReplacement = ({
  event,
  persisted,
  selected,
}: Replacement) =>
  Effect.flatMap(makeQueryClient(), (client) =>
    Effect.promise(async () => {
      const queryKey = ["owned-snapshot"];
      const cache = client.getQueryCache();
      const online = onlineManager.isOnline();
      const paused = event === "paused" || event === "reconnect";
      const ended = event === "finish" || event === "fail";
      const signals: AbortSignal[] = [];
      const release = gate();
      const stopped = gate();
      const failure = new Error("initial fetch failed");
      let refetched: Promise<unknown> | undefined;
      let settled = false;

      const replacement = async ({
        signal,
      }: QueryFunctionContext<string[]>) => {
        signals.push(signal);
        await release.promise;

        return 2;
      };

      const queryFn = async (context: QueryFunctionContext<string[]>) => {
        if (paused || signals.length > 0) {
          return await replacement(context);
        }

        signals.push(context.signal);

        if (event === "fail") {
          throw failure;
        }

        if (event === "publish") {
          client.setQueryData(queryKey, 1);
        }

        if (event === "remove" || event === "cancel") {
          await stopped.promise;
        }

        return 1;
      };

      const fresh = async () =>
        await captureFailure(client.query({ queryKey, queryFn: replacement }));

      const refetch = async () => {
        await client.refetchQueries({ queryKey });
      };

      client.setQueryData(queryKey, 0);

      const stop = onQueryResult(cache, () => {
        if (event === "publish") {
          refetched ??= refetch();
        } else if (ended) {
          refetched ??= fresh();
        }
      });

      try {
        if (paused) {
          onlineManager.setOnline(false);
        }

        const captured = captureFailure(
          fetchStreamSnapshot(client, {
            queryKey,
            queryFn,
            networkMode: "online",
            ...(persisted && { persister: runDirectly }),
            ...(selected && { select }),
          })
        ).finally(() => {
          settled = true;
        });

        if (event === "remove") {
          client.removeQueries({ queryKey });
          refetched = fresh();
        } else if (event === "cancel") {
          void client.cancelQueries({ queryKey });
          refetched = refetch();
        } else if (paused) {
          if (event === "reconnect") {
            onlineManager.setOnline(true);
          }

          const current = cache.find({ queryKey });

          if (!current) {
            throw new Error("Missing paused query");
          }

          refetched = captureFailure(
            current.fetch(undefined, { cancelRefetch: true })
          );
        }

        stopped.open();
        await setImmediate();

        const beforeRelease = {
          settled,
          status: client.getQueryState(queryKey)?.fetchStatus,
        };

        const options = cache.find<number, Error, number>({
          queryKey,
        })?.options;

        if (!options) {
          throw new Error("Missing replacement");
        }

        const callbacks = inspectCallbacks(options, queryFn, replacement);

        if (event === "paused") {
          onlineManager.setOnline(true);
          cache.onOnline();
        }

        release.open();
        const value = await captured;
        const next = await refetched;
        const result = value instanceof CancelledError ? "cancelled" : value;

        return {
          result: value === failure ? "failed" : result,
          beforeRelease,
          callbacks,
          next,
          interrupted: signals
            .slice(ended ? 1 : 0)
            .map((signal) => signal.aborted),
          data: client.getQueryData(queryKey),
          idle: client.getQueryState(queryKey)?.fetchStatus === "idle",
        };
      } finally {
        stopped.open();
        release.open();
        stop();

        if (paused) {
          onlineManager.setOnline(online);
        }
      }
    })
  );

export const failurePoints = [
  "retry",
  "retry-query",
  "fallback",
  "handler",
  "abort",
  "cancel",
  "cleanup",
] as const;

export type FailurePoint = (typeof failurePoints)[number];

export const observeFailure = (point: FailurePoint) => {
  const failure = new Error("failed attempt");
  const handler = new Error("cache error handler failed");

  const queryCache = new QueryCache({
    onError: () => {
      if (point === "handler") {
        throw handler;
      }
    },
  });

  return Effect.flatMap(makeQueryClient({ queryCache }), (client) =>
    Effect.promise(async () => {
      const queryKey = ["snapshot-failure"];
      const retry = point === "retry" || point === "retry-query";
      let attempts = 0;
      let previous: (() => Promise<number>) | undefined;
      let refused = false;

      const result = await captureFailure(
        fetchStreamSnapshot(client, {
          queryKey,
          retry: retry ? 1 : false,
          retryDelay: 0,
          queryFn: ({ signal }): number => {
            if (attempts > 1) {
              return 2;
            }

            if (
              point === "abort" ||
              point === "cancel" ||
              point === "cleanup"
            ) {
              client.setQueryData(queryKey, 1);

              if (point === "cancel") {
                throw new CancelledError();
              }

              if (point === "abort") {
                signal.throwIfAborted();
              }
            }

            throw failure;
          },
          persister: async (run, ctx) => {
            attempts += 1;

            if (point === "retry-query") {
              if (previous) {
                const late = await captureFailure(previous());
                refused =
                  late instanceof CancelledError && late.revert === true;

                return await run(ctx);
              }

              previous = async () => await run(ctx);
            }

            if (attempts > 1) {
              return 8;
            }

            try {
              return await run(ctx);
            } catch (error) {
              if (point === "fallback") {
                return 8;
              }

              throw error;
            }
          },
        })
      );

      const outcome = result === failure ? "failure" : result;

      return {
        result: result === handler ? "handler" : outcome,
        attempts,
        refused,
        status: queryCache.find({ queryKey })?.state.status,
      };
    })
  );
};
