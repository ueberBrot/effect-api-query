import { getEventListeners } from "node:events";
import { setImmediate } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import { CancelledError, QueryClient } from "@tanstack/query-core";
import type { QueryFunctionContext } from "@tanstack/query-core";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { vi } from "vite-plus/test";
import { createTrace } from "vitest-spock";

import { fetchStreamSnapshot } from "#effect-api-query/advanced";

import { gate } from "../fixtures/async";
import { checkTrace } from "../fixtures/spec-trace";

type SnapshotEvent =
  | "start"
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
      return "Cancelled";
    }

    return error instanceof DOMException && error.name === "TimeoutError"
      ? "TimedOut"
      : (failures.get(error) ?? String(error));
  }
};

const runs: readonly {
  readonly name: string;
  readonly turns: readonly (readonly SnapshotEvent[])[];
}[] = [
  { name: "a publication", turns: [["start"], ["publish"], ["clean"]] },
  {
    name: "a publication and a failed cleanup",
    turns: [["start"], ["publish"], ["break"]],
  },
  { name: "the end of the query", turns: [["start"], ["finish"]] },
  { name: "a failed query", turns: [["start"], ["fail"]] },
  { name: "a timeout", turns: [["start"], ["time_out"], ["clean"]] },
  {
    name: "an abort and a failed cleanup",
    turns: [["start"], ["abort"], ["break"]],
  },
  {
    name: "a cancelled refetch",
    turns: [["start"], ["cancel"], ["clean"]],
  },
  { name: "a cancelled persister", turns: [["cancel"], ["start"]] },
  {
    name: "a cancelled persister that goes on at once",
    turns: [["cancel", "start"]],
  },
  { name: "a timed out persister", turns: [["time_out"], ["start"]] },
  {
    name: "a timeout just before a start",
    turns: [["time_out", "start"]],
  },
  {
    name: "an abort just before a start",
    turns: [["abort", "start"]],
  },
  { name: "a restored value", turns: [["restore"], ["start"]] },
  { name: "a failed persister", turns: [["lose"], ["start"]] },
  {
    name: "a publication just before the timeout and the abort",
    turns: [["start"], ["publish", "time_out", "abort"], ["clean"]],
  },
  {
    name: "a publication just after the timeout",
    turns: [["start"], ["time_out", "publish"], ["clean"]],
  },
];

const recordSnapshot = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity, retry: false } },
  });

  queryClient.setQueryData(queryKey, "old");

  const controller = new AbortController();
  const persister = gate();
  const restored = Deferred.makeUnsafe<string, Error>();
  const ending = Deferred.makeUnsafe<string, Error>();
  const cleanup = Deferred.makeUnsafe<string, Error>();
  let executions = 0;
  let outcome = "Pending";

  const observe = () => ({
    outcome,
    timer: vi.getTimerCount() > 0,
    listener: getEventListeners(controller.signal, "abort").length > 0,
    subscribed: queryClient.getQueryCache().hasListeners(),
  });

  const trace = createTrace();

  const queryFn = async ({ signal }: QueryFunctionContext) => {
    executions += 1;

    const exit = await Effect.runPromiseExit(Deferred.await(ending), {
      signal,
    });

    return signal.aborted
      ? await Effect.runPromise(Deferred.await(cleanup))
      : await Effect.runPromise(exit);
  };

  const settled = (async () => {
    outcome = await readOutcome(
      fetchStreamSnapshot(
        queryClient,
        {
          queryKey,
          queryFn,
          persister: async (run, context) =>
            await Promise.race([
              Effect.runPromise(Deferred.await(restored)),
              persister.promise.then(async () => {
                const execution = run(context);
                trace.step("start", {
                  execution: executions === 0 ? "Refused" : "Running",
                });

                return await execution;
              }),
            ]),
        },
        { signal: controller.signal, timeoutMs: 10 }
      )
    );

    trace.step("settle", observe());
  })();

  trace.init(observe());

  const events: Record<SnapshotEvent, () => void> = {
    start: persister.open,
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

  return { trace, events, settled };
};

describe("stream snapshot spec", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe.each(runs)("$name", ({ turns }) => {
    it.effect("settles as the spec allows", () =>
      Effect.gen(function* replayTurns() {
        const { trace, events, settled } = recordSnapshot();

        for (const turn of turns) {
          for (const event of turn) {
            events[event]();
          }

          yield* Effect.promise(async () => {
            await setImmediate();
          });
        }

        const outcome = yield* Effect.promise(async () => {
          await settled;
          vi.useRealTimers();

          return await checkTrace("stream_snapshot", "snapshot", trace);
        });

        expect(outcome).toStrictEqual({ kind: "matches" });
      })
    );
  });
});
