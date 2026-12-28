import { setImmediate } from "node:timers/promises";

import { describe, expect, it, vi } from "@effect/vitest";
import { MutationObserver, QueryClient } from "@tanstack/query-core";
import * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { createTrace } from "vitest-spock";

import { configureUtils, createRpcQueryUtils } from "#effect-api-query";
import { publishStream } from "#effect-api-query/core/stream-publication";

import { captureFailure, dieDefect, gate } from "../fixtures/async";
import { serveRpc } from "../fixtures/in-process-server";
import { makeSlowCleanupUtils } from "../fixtures/slow-cleanup";
import { checkTrace } from "../fixtures/spec-trace";

type SourceStep = number | "wait" | "end" | "fail" | "interrupt";

const accountsRpc = RpcGroup.make(
  Rpc.make("accounts.read", { success: Schema.Int }),
  Rpc.make("accounts.rename", { success: Schema.Int })
);

const terminate = (step: "end" | "fail" | "interrupt") => {
  if (step === "end") {
    return Cause.done();
  }

  return step === "fail" ? Effect.fail("broken" as const) : Effect.interrupt;
};

interface PublicationRun {
  readonly model: "batches" | "wide_batches" | "coalesced";
  readonly steps: readonly SourceStep[];
}

const publicationRuns: readonly PublicationRun[] = [
  { model: "batches", steps: [2, "wait", 3, "end"] },
  { model: "wide_batches", steps: [3, 1, "wait", 1, "fail"] },
  { model: "wide_batches", steps: [1, 2, "interrupt"] },
  { model: "coalesced", steps: [2, "wait", 1, 2, "end"] },
];

describe("specs in spec/", () => {
  describe.each(publicationRuns)("$model after $steps", ({ model, steps }) => {
    it.effect("publishes as its spec allows", () =>
      Effect.gen(function* recordPublication() {
        const queue = yield* Queue.unbounded<Exclude<SourceStep, "wait">>();
        const published: (readonly number[])[] = [];
        let emitted = 0;
        const trace = createTrace({ emitted, published: [], closed: false });

        const source = Stream.fromPull(
          Effect.succeed(
            Effect.gen(function* pullNextStep() {
              const step = yield* Queue.take(queue);

              if (!Predicate.isNumber(step)) {
                trace.step(step);

                return yield* terminate(step);
              }

              const first = emitted;
              emitted += step;
              trace.step("emit", [step], { emitted });

              return Arr.makeBy(step, (index) => first + index);
            })
          )
        );

        const sizes = {
          batches: 2,
          wide_batches: 4,
          coalesced: "latest",
        } as const;

        const consumer = yield* publishStream(
          source,
          { size: sizes[model], maxWaitMs: 50 },
          (values) => {
            published.push(values);
            trace.step("publish", { published: [...published] });
          }
        ).pipe(Effect.forkChild);

        for (const step of steps) {
          if (step === "wait") {
            yield* TestClock.adjust(50);
          } else {
            yield* Queue.offer(queue, step);
            yield* TestClock.adjust(0);
          }
        }

        yield* Fiber.await(consumer);
        trace.step("close", { published, closed: true });

        const outcome = yield* Effect.promise(
          async () => await checkTrace("stream_publication", model, trace)
        );

        expect(outcome).toStrictEqual({ kind: "matches" });
      })
    );
  });

  it.each([
    { name: "a mutation that settles", timeoutMs: undefined },
    { name: "timeoutMs", timeoutMs: 5 },
  ])(
    "dispose closes a tree after $name as its spec allows",
    async ({ timeoutMs }) => {
      const reading = gate();
      const renaming = gate();
      const release = gate();

      const trace = createTrace({
        runtime: "Unbuilt",
        disposed: false,
        deadline: false,
      });

      const server = serveRpc(
        accountsRpc,
        accountsRpc.toLayer({
          "accounts.read": () =>
            Effect.sync(reading.open).pipe(Effect.andThen(Effect.never)),
          "accounts.rename": () =>
            Effect.sync(renaming.open).pipe(
              Effect.andThen(
                Effect.promise(async () => {
                  await release.promise;
                })
              ),
              Effect.map(() => {
                trace.step("finish_drained", ["mutation"], {
                  "drained[mutation]": "Finished",
                });

                return 1;
              }),
              Effect.onInterrupt(() =>
                Effect.sync(() =>
                  trace.step("force", { "drained[mutation]": "Stopped" })
                )
              )
            ),
        })
      );

      const rpc = createRpcQueryUtils(accountsRpc, {
        layer: Layer.merge(
          server.rpc,
          Layer.effectDiscard(
            Effect.acquireRelease(
              Effect.sync(() => trace.step("build", { runtime: "Open" })),
              () =>
                Effect.sync(() => trace.step("close", { runtime: "Closed" }))
            )
          )
        ),
      });

      trace.step("start_interrupted", ["query"]);

      const queryClient = new QueryClient();

      const read = captureFailure(
        queryClient.query({ ...rpc.accounts.read.queryOptions(), retry: false })
      );

      trace.step("start_drained", ["mutation"]);

      const renamed = captureFailure(rpc.accounts.rename.call());

      await Promise.all([reading.promise, renaming.promise]);
      trace.step("dispose", [timeoutMs !== undefined], { disposed: true });
      const disposed = rpc.dispose({ timeoutMs });

      trace.step("start_drained", ["call"], { "drained[call]": "Refused" });
      const refused = await captureFailure(rpc.accounts.rename.call());
      expect(dieDefect(refused)).toMatchObject({ code: "UtilsDisposed" });
      await read;
      trace.step("stop_interrupted", ["query"]);

      if (timeoutMs === undefined) {
        release.open();
      }

      await Promise.all([disposed, renamed]);
      await server.dispose();

      await expect(
        checkTrace("layer_dispose", "lifecycle", trace)
      ).resolves.toStrictEqual({ kind: "matches" });
    }
  );

  it.each([
    { name: "runs in time", timeoutMs: undefined, end: 1 },
    {
      name: "goes on after timeoutMs",
      timeoutMs: 5,
      end: "UtilsDisposed",
    },
  ])(
    "dispose handles a mutation in an interceptor that $name as its spec allows",
    async ({ timeoutMs, end }) => {
      const intercepted = gate();
      const resumed = gate();
      const trace = createTrace({ runtime: "Unbuilt", disposed: false });
      let running = "call";

      const server = serveRpc(
        accountsRpc,
        accountsRpc.toLayer({
          "accounts.read": () => Effect.succeed(1),
          "accounts.rename": () =>
            Effect.sync(() => {
              if (running === "mutation") {
                trace.step("resume", [running]);
              }

              trace.step("finish_drained", [running]);

              return 1;
            }),
        })
      );

      const rpc = createRpcQueryUtils(accountsRpc, {
        layer: Layer.merge(
          server.rpc,
          Layer.effectDiscard(
            Effect.acquireRelease(
              Effect.sync(() => trace.step("build", { runtime: "Open" })),
              () =>
                Effect.sync(() => trace.step("close", { runtime: "Closed" }))
            )
          )
        ),
      });

      const accounts = configureUtils(rpc.accounts, {
        mutation: {
          interceptors: [
            async ({ next }) => {
              trace.step("hold", ["mutation"], { "drained[mutation]": "Held" });
              intercepted.open();
              await resumed.promise;
              running = "mutation";

              return await next();
            },
          ],
        },
      });

      trace.step("start_drained", ["call"]);
      await rpc.accounts.rename.call();

      const renamed = captureFailure(
        new MutationObserver(
          new QueryClient(),
          accounts.rename.mutationOptions()
        ).mutate()
      );

      await intercepted.promise;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

      try {
        trace.step("dispose", [timeoutMs !== undefined], { disposed: true });
        const disposed = rpc.dispose({ timeoutMs });

        if (timeoutMs === undefined) {
          await setImmediate();
        } else {
          vi.advanceTimersByTime(timeoutMs);
          trace.step("force", { "drained[mutation]": "Refused" });
        }

        resumed.open();
        await disposed;
      } finally {
        vi.useRealTimers();
      }

      const outcome = await renamed;
      const defect = dieDefect(outcome);
      expect(
        Predicate.hasProperty(defect, "code") ? defect.code : outcome
      ).toBe(end);
      await server.dispose();

      await expect(
        checkTrace("layer_dispose", "lifecycle", trace)
      ).resolves.toStrictEqual({ kind: "matches" });
    }
  );

  it.each([
    { interrupted: "query", ends: true },
    { interrupted: "stream", ends: true },
    { interrupted: "query", ends: false },
    { interrupted: "stream", ends: false },
  ] as const)(
    "dispose handles the finalizers of a $interrupted (they end: $ends) as its spec allows",
    async ({ interrupted, ends }) => {
      const trace = createTrace({ runtime: "Unbuilt", disposed: false });

      const { entered, released, http } = makeSlowCleanupUtils((event) => {
        if (event === "opened") {
          trace.step("build", { runtime: "Open" });
        } else if (event === "cleaned") {
          trace.step("stop_interrupted", [interrupted], {
            [`interrupted[${interrupted}]`]: "Stopped",
          });
        } else {
          trace.step("close", { runtime: "Closed" });
        }
      });

      const { read, watch } = http.reports;
      const queryClient = new QueryClient();
      trace.step("start_interrupted", [interrupted]);

      const failed = captureFailure(
        interrupted === "query"
          ? queryClient.query(read.queryOptions({ retry: false }))
          : queryClient.query(watch.liveOptions({ retry: false }))
      );

      await entered.promise;
      trace.step("dispose", [false], { disposed: true });

      if (ends) {
        const disposed = http.dispose();
        await setImmediate();
        released.open();
        await disposed;
      } else {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

        try {
          const disposed = http.dispose();
          await vi.advanceTimersByTimeAsync(4999);
          trace.step("give_up_finalizers", { overdue: true });
          await vi.advanceTimersByTimeAsync(1);
          await disposed;
        } finally {
          vi.useRealTimers();
          released.open();
        }
      }

      await failed;

      await expect(
        checkTrace("layer_dispose", "lifecycle", trace)
      ).resolves.toStrictEqual({ kind: "matches" });
    }
  );
});
