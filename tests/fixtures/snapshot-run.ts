import { getEventListeners } from "node:events";
import { setImmediate } from "node:timers/promises";

import { CancelledError, QueryCache, QueryClient } from "@tanstack/query-core";
import type {
  QueryFunctionContext,
  QueryPersister,
} from "@tanstack/query-core";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { vi } from "vite-plus/test";
import { createTrace } from "vitest-spock";

import { fetchStreamSnapshot } from "#effect-api-query/advanced";

import { gate } from "./async";
import { withFakeTimers } from "./timers";

export type SnapshotEvent =
  | "start"
  | "start_on_settle"
  | "restore"
  | "lose"
  | "publish"
  | "finish"
  | "fail"
  | "time_out"
  | "abort"
  | "cancel"
  | "clean"
  | "break";

const queryKey = ["snapshot"];
const aborted = new Error("request aborted");
const queryFailed = new Error("query failed");
const cleanupFailed = new Error("cleanup failed");

const failures = new Map<unknown, string>([
  [aborted, "Aborted"],
  [queryFailed, "Failed"],
  [cleanupFailed, "Failed"],
]);

const readOutcome = async (snapshot: Promise<string>) => {
  try {
    const value = await snapshot;

    return value === "new" ? "Value" : value;
  } catch (error) {
    if (error instanceof CancelledError) {
      return error.revert === true ? "Cancelled" : "CancelledWithoutRevert";
    }

    return error instanceof DOMException && error.name === "TimeoutError"
      ? "TimedOut"
      : (failures.get(error) ?? String(error));
  }
};

const recordSnapshot = (independent: boolean) => {
  const persister = gate();
  let startOnSettle = false;

  const queryClient = new QueryClient({
    queryCache: new QueryCache({
      onSettled: () => {
        if (startOnSettle) {
          persister.open();
        }
      },
    }),
    defaultOptions: { queries: { gcTime: Infinity, retry: false } },
  });

  queryClient.setQueryData(queryKey, "old");

  const controller = new AbortController();
  const restored = Deferred.makeUnsafe<string, Error>();
  const ending = Deferred.makeUnsafe<string, Error>();
  const cleanup = Deferred.makeUnsafe<string, Error>();
  let executions = 0;
  let outcome = "Pending";
  let native: AbortSignal | undefined;
  let invocation: AbortSignal | undefined;
  let refused = false;

  const observe = () => ({
    outcome,
    timer: vi.getTimerCount() > 0,
    listener: getEventListeners(controller.signal, "abort").length > 0,
    subscribed: queryClient.getQueryCache().hasListeners(),
  });

  const trace = createTrace();

  const queryFn = async ({ signal }: QueryFunctionContext) => {
    executions += 1;
    invocation = signal;

    const exit = await Effect.runPromiseExit(Deferred.await(ending), {
      signal,
    });

    return signal.aborted
      ? await Effect.runPromise(Deferred.await(cleanup))
      : await Effect.runPromise(exit);
  };

  const persist: QueryPersister<string> = async (run, context) => {
    native = context.signal;

    return await Promise.race([
      Effect.runPromise(Deferred.await(restored)),
      persister.promise.then(async () => {
        const execution = run(
          independent
            ? { ...context, signal: new AbortController().signal }
            : context
        );

        trace.step("start", {
          execution: executions === 0 ? "Refused" : "Running",
        });

        try {
          return await execution;
        } catch (error) {
          refused =
            executions === 0 &&
            error instanceof CancelledError &&
            error.revert === true;
          throw error;
        }
      }),
    ]);
  };

  const settled = (async () => {
    outcome = await readOutcome(
      fetchStreamSnapshot(
        queryClient,
        { queryKey, queryFn, persister: persist },
        { signal: controller.signal, timeoutMs: 10 }
      )
    );
    trace.step("settle", observe());
  })();

  trace.init(observe());

  const events: Record<SnapshotEvent, () => void> = {
    start: persister.open,
    start_on_settle: () => {
      startOnSettle = true;
    },
    restore: () => {
      trace.step("restore", [false]);
      Deferred.doneUnsafe(restored, Exit.succeed("new"));
    },
    lose: () => {
      trace.step("restore", [true]);
      Deferred.doneUnsafe(restored, Exit.fail(queryFailed));
    },
    publish: () => {
      trace.step("publish");
      queryClient.setQueryData(queryKey, "new");
    },
    finish: () => {
      trace.step("finish");
      Deferred.doneUnsafe(ending, Exit.succeed("new"));
    },
    fail: () => {
      trace.step("fail");
      Deferred.doneUnsafe(ending, Exit.fail(queryFailed));
    },
    time_out: () => {
      trace.step("time_out");
      vi.advanceTimersByTime(10);
    },
    abort: () => {
      trace.step("abort");
      controller.abort(aborted);
    },
    cancel: () => {
      trace.step("cancel");
      void queryClient.cancelQueries({ queryKey });
    },
    clean: () => {
      trace.step("clean", [false], observe());
      Deferred.doneUnsafe(cleanup, Exit.succeed("closed"));
    },
    break: () => {
      trace.step("clean", [true], observe());
      Deferred.doneUnsafe(cleanup, Exit.fail(cleanupFailed));
    },
  };

  const inspect = () => {
    const options = queryClient
      .getQueryCache()
      .find<string, Error, string>({ queryKey })?.options;

    return {
      ...observe(),
      ownerListeners:
        native === undefined ? 0 : getEventListeners(native, "abort").length,
      idle: queryClient.isFetching() === 0,
      restored: options?.queryFn === queryFn && options.persister === persist,
      executions,
      refused,
      interrupted: invocation?.aborted ?? false,
    };
  };

  return {
    trace,
    events,
    settled,
    inspect,
    clear: () => {
      Deferred.doneUnsafe(restored, Exit.succeed("unused"));
      Deferred.doneUnsafe(ending, Exit.succeed("unused"));
      Deferred.doneUnsafe(cleanup, Exit.succeed("closed"));
      queryClient.clear();
    },
  };
};

export const replaySnapshot = async (
  turns: readonly (readonly SnapshotEvent[])[],
  independent = false
) =>
  await withFakeTimers(async () => {
    const { trace, events, settled, inspect, clear } =
      recordSnapshot(independent);

    const during: ReturnType<typeof inspect>[] = [];

    try {
      const after = await Effect.runPromise(
        Effect.gen(function* replayTurns() {
          const states = [];

          for (const turn of turns) {
            for (const event of turn) {
              events[event]();
              during.push(inspect());
            }

            yield* Effect.promise(async () => {
              await setImmediate();
            });
            states.push(inspect());
          }

          return states;
        })
      );

      await Promise.race([settled, setImmediate()]);

      return { trace, during, after, last: inspect() };
    } finally {
      clear();
    }
  });
