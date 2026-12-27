import { once } from "node:events";
import { setImmediate } from "node:timers/promises";

import { it } from "@effect/vitest";
import {
  CancelledError,
  noop,
  onlineManager,
  QueryCache,
  QueryClient,
  QueryObserver,
} from "@tanstack/query-core";
import type {
  QueryFunction,
  QueryFunctionContext,
  QueryKey,
} from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Stream from "effect/Stream";
import { describe, expect, it as test, vi } from "vite-plus/test";

import { createRpcQueryUtils, isEffectRpcQueryError } from "#effect-api-query";
import type { KeyPrefix } from "#effect-api-query";
import { fetchStreamSnapshot } from "#effect-api-query/advanced";

import { captureFailure, gate } from "../fixtures/async.ts";
import { group, makeWatchUtils, watchGroup } from "../fixtures/effect-rpc.ts";
import { fakeFlatClient } from "../fixtures/fake-clients.ts";
import {
  makeQueryClient,
  trackSnapshotSubscriptions,
} from "../fixtures/query-cache.ts";
import { releaseDefects } from "../fixtures/stream-finalizers";

const makePreviouslyHashedClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        queryKeyHashFn: (key) => `old:${JSON.stringify(key)}`,
      },
    },
  });

const changeHashing = (queryClient: QueryClient, prefix: QueryKey) => {
  queryClient.setQueryDefaults(prefix, {
    retry: false,
    queryKeyHashFn: (key) => `new:${JSON.stringify(key)}`,
  });
};

const runDirectly = async (
  run: QueryFunction<number, string[]>,
  context: QueryFunctionContext<string[]>
) => await run(context);

const makeRuns = () => {
  const started = gate();
  const release = gate();
  const signals: AbortSignal[] = [];

  const queryFn = async ({ signal }: { readonly signal: AbortSignal }) => {
    signals.push(signal);
    const run = signals.length;

    if (run === 1) {
      started.open();
      await Effect.runPromise(Effect.never, { signal }).catch(noop);
    } else {
      await release.promise;
    }

    return run;
  };

  return { queryFn, release, signals, started };
};

const refetchAfterSnapshot = (
  trigger: "callback" | "subscriber",
  first: Stream.Stream<number>
) =>
  Effect.gen(function* refetchesSettledStream() {
    let runs = 0;
    const settled = gate();

    const rpc = yield* makeWatchUtils(
      () =>
        Stream.unwrap(
          Effect.promise(async () => {
            runs += 1;

            if (runs === 1) {
              return first;
            }

            await settled.promise;

            return Stream.make(runs);
          })
        ),
      ["refetched-snapshot", trigger]
    );

    const options = rpc.watch.streamedOptions({ maxChunks: 10 });
    let refetched: Promise<void> | undefined;

    const refetch = () => {
      if (runs === 1) {
        refetched ??= queryClient.refetchQueries({
          queryKey: options.queryKey,
        });
      }
    };

    const queryClient: QueryClient = new QueryClient({
      queryCache: new QueryCache(
        trigger === "callback" ? { onSettled: refetch } : {}
      ),
    });

    if (trigger === "subscriber") {
      queryClient.getQueryCache().subscribe((event) => {
        if (
          event.type === "updated" &&
          (event.action.type === "success" || event.action.type === "error")
        ) {
          refetch();
        }
      });
    }

    return yield* Effect.promise(async () => {
      await fetchStreamSnapshot(queryClient, options).catch(noop);
      settled.open();
      await refetched;

      return queryClient.getQueryState(options.queryKey);
    });
  });

const makeOpenHistory = (keyPrefix: KeyPrefix) => {
  const finalized = Deferred.makeUnsafe<boolean>();

  const source = Stream.succeed(2).pipe(
    Stream.concat(Stream.never),
    Stream.ensuring(Deferred.succeed(finalized, true))
  );

  const options = createRpcQueryUtils(watchGroup, {
    client: fakeFlatClient(watchGroup, () => source),
    keyPrefix,
  }).watch.streamedOptions({ maxChunks: "unbounded" });

  return { finalized, options };
};

describe("stream snapshots", () => {
  test("accepts a native persister result without executing the query function", async () => {
    const client = new QueryClient();
    const queryFn = vi.fn<() => number>(() => 1);

    try {
      await expect(
        fetchStreamSnapshot(client, {
          queryKey: ["persisted-snapshot"],
          queryFn,
          persister: async () => await Promise.resolve(42),
          select: String,
        })
      ).resolves.toBe("42");
      expect(queryFn).not.toHaveBeenCalled();
    } finally {
      client.clear();
    }
  });

  test("drains every invocation accepted from a native persister", async () => {
    const client = new QueryClient();
    const entered = Deferred.makeUnsafe<boolean>();
    const release = Deferred.makeUnsafe<boolean>();
    let calls = 0;
    let settled = false;

    const snapshot = (async () => {
      const data = await fetchStreamSnapshot(client, {
        queryKey: ["concurrent-persister"],
        queryFn: async () => {
          calls += 1;

          if (calls === 1) {
            Deferred.doneUnsafe(entered, Exit.succeed(true));
            await Effect.runPromise(Deferred.await(release));

            return 1;
          }

          return 2;
        },
        persister: async (run, context) => {
          void captureFailure(Promise.resolve(run(context)));

          return await run(context);
        },
      });

      settled = true;

      return data;
    })();

    try {
      await Effect.runPromise(Deferred.await(entered));
      await setImmediate();
      expect({ calls, settled }).toStrictEqual({ calls: 2, settled: false });
      Deferred.doneUnsafe(release, Exit.succeed(true));
      await expect(snapshot).resolves.toBe(2);
    } finally {
      Deferred.doneUnsafe(release, Exit.succeed(true));
      await snapshot;
      client.clear();
    }
  });

  it.effect(
    "uses cached snapshots without acquiring a stream and requires ownership for fresh capture",
    () =>
      Effect.gen(function* capturesCachedSnapshotsWithOwnership() {
        const entered = yield* Deferred.make<boolean>();
        const emit = yield* Deferred.make<boolean>();
        const finalized = yield* Deferred.make<boolean>();
        let executions = 0;

        const rpc = yield* makeWatchUtils(
          () =>
            Stream.fromEffect(
              Effect.sync(() => {
                executions += 1;
              }).pipe(
                Effect.andThen(Deferred.succeed(entered, true)),
                Effect.andThen(Deferred.await(emit)),
                Effect.as(1)
              )
            ).pipe(
              Stream.concat(Stream.never),
              Stream.ensuring(Deferred.succeed(finalized, true))
            ),
          ["snapshot"]
        );

        const options = rpc.watch.liveOptions({
          retry: false,
          staleTime: Infinity,
        });

        const queryClient = new QueryClient();
        const cache = queryClient.getQueryCache();
        const subscriptions = trackSnapshotSubscriptions(queryClient);
        const capture = subscriptions.capture();

        try {
          queryClient.setQueryData(options.queryKey, 0);

          const cached = yield* Effect.promise(
            async () =>
              await fetchStreamSnapshot(queryClient, options, {
                mode: "cached",
              })
          );

          expect({
            cached,
            executions,
            subscriptions: subscriptions.subscribe.mock.calls.length,
          }).toStrictEqual({ cached: 0, executions: 0, subscriptions: 0 });

          const pending = captureFailure(
            fetchStreamSnapshot(queryClient, options)
          );

          yield* Deferred.await(entered);
          yield* Effect.promise(async () => {
            await expect(
              fetchStreamSnapshot(queryClient, options)
            ).rejects.toThrow("idle query without observers");
          });
          expect(Deferred.isDoneUnsafe(finalized)).toBe(false);
          yield* Deferred.succeed(emit, true);
          const fresh = yield* Effect.promise(async () => await pending);
          expect({
            fresh,
            finalized: Deferred.isDoneUnsafe(finalized),
            executions,
          }).toStrictEqual({ fresh: 1, finalized: true, executions: 1 });

          const observer = new QueryObserver(queryClient, {
            ...options,
            enabled: false,
          });

          const stop = observer.subscribe(() => {});

          try {
            yield* Effect.promise(async () => {
              await expect(
                fetchStreamSnapshot(queryClient, options)
              ).rejects.toThrow("idle query without observers");
            });
            expect(
              queryClient.getQueryState(options.queryKey)?.isInvalidated
            ).toBe(false);

            const observed = yield* Effect.promise(
              async () =>
                await fetchStreamSnapshot(queryClient, options, {
                  mode: "cached",
                })
            );

            expect({
              observed,
              fetching: queryClient.isFetching(),
            }).toStrictEqual({
              observed: 1,
              fetching: 0,
            });
          } finally {
            stop();
          }

          capture.expectReleased();
        } finally {
          yield* Effect.promise(async () => {
            await queryClient.cancelQueries();
          });
          queryClient.clear();
          expect(cache.hasListeners()).toBe(false);
          subscriptions.subscribe.mockRestore();
        }
      })
  );

  test("captures the current hash without cancelling or invalidating a historical observed query", async () => {
    const queryClient = makePreviouslyHashedClient();
    const queryKey = ["snapshot-hash", 1];
    const entered = Deferred.makeUnsafe<boolean>();
    let oldSignal: AbortSignal | undefined;

    const observer = new QueryObserver(queryClient, {
      queryKey,
      queryFn: async ({ signal }) => {
        oldSignal = signal;
        queryClient.setQueryData(queryKey, 1);
        Deferred.doneUnsafe(entered, Exit.succeed(true));

        return await Effect.runPromise(Effect.never, { signal }).catch(() => 1);
      },
    });

    const unsubscribe = observer.subscribe(() => {});
    let executions = 0;
    let finalized = false;

    const options = {
      queryKey,
      queryFn: async ({ signal }: { readonly signal: AbortSignal }) => {
        executions += 1;
        queryClient.setQueryData(queryKey, 2);
        await Effect.runPromise(Effect.never, { signal }).catch(() => {});
        finalized = true;

        return 2;
      },
    };

    const subscriptions = trackSnapshotSubscriptions(queryClient);
    const capture = subscriptions.capture();

    try {
      await Effect.runPromise(Deferred.await(entered));
      const historical = observer.getCurrentQuery();

      changeHashing(queryClient, ["snapshot-hash"]);

      await expect(fetchStreamSnapshot(queryClient, options)).resolves.toBe(2);
      expect({
        finalized,
        historical: historical.state,
        aborted: oldSignal?.aborted,
        current: queryClient.getQueryData(queryKey),
      }).toMatchObject({
        finalized: true,
        historical: {
          data: 1,
          fetchStatus: "fetching",
          isInvalidated: false,
        },
        aborted: false,
        current: 2,
      });
      await expect(
        fetchStreamSnapshot(queryClient, options, { mode: "cached" })
      ).resolves.toBe(2);
      expect({
        executions,
        subscriptions: subscriptions.subscribe.mock.calls.length,
      }).toStrictEqual({ executions: 1, subscriptions: 1 });
      capture.expectReleased();
    } finally {
      unsubscribe();
      await queryClient.cancelQueries();
      queryClient.clear();
      expect(queryClient.getQueryCache().hasListeners()).toBe(false);
      subscriptions.subscribe.mockRestore();
    }
  });

  test("times out cached capture when only a historical hash has data", async () => {
    const queryClient = makePreviouslyHashedClient();
    const queryKey = ["snapshot-timeout", 1];
    queryClient.setQueryData(queryKey, 1);

    changeHashing(queryClient, ["snapshot-timeout"]);

    let finalized = false;
    const subscriptions = trackSnapshotSubscriptions(queryClient);
    const capture = subscriptions.capture();

    try {
      await expect(
        fetchStreamSnapshot(
          queryClient,
          {
            queryKey,
            queryFn: async ({ signal }) => {
              try {
                return await Effect.runPromise(Effect.never, { signal });
              } finally {
                finalized = true;
              }
            },
          },
          { mode: "cached", timeoutMs: 10 }
        )
      ).rejects.toMatchObject({ name: "TimeoutError" });
      expect({
        finalized,
        fetching: queryClient.isFetching(),
        listeners: queryClient.getQueryCache().hasListeners(),
      }).toStrictEqual({
        finalized: true,
        fetching: 0,
        listeners: false,
      });
      capture.expectReleased();
    } finally {
      await queryClient.cancelQueries();
      queryClient.clear();
      subscriptions.subscribe.mockRestore();
    }
  });

  test.each(["coalesced", "streamed"] as const)(
    "waits for cleanup and preserves its complete Cause in %s queries",
    async (operation) => {
      const closing = Deferred.makeUnsafe<boolean>();
      const release = Deferred.makeUnsafe<boolean>();

      const cleanup = Deferred.succeed(closing, true).pipe(
        Effect.andThen(Deferred.await(release)),
        Effect.andThen(Effect.failCause(releaseDefects))
      );

      const values = Stream.succeed(1).pipe(Stream.concat(Stream.never));
      const source = values.pipe(Stream.ensuring(cleanup));
      const client = fakeFlatClient(watchGroup, () => source);

      const rpc = createRpcQueryUtils(watchGroup, {
        client,
        keyPrefix: ["snapshot-client-cleanup", operation],
      });

      const queryClient = new QueryClient();

      const pending =
        operation === "streamed"
          ? fetchStreamSnapshot(
              queryClient,
              rpc.watch.streamedOptions({ maxChunks: "unbounded" })
            )
          : fetchStreamSnapshot(
              queryClient,
              rpc.watch.liveOptions({ coalesceMs: 50 })
            );

      let settled = false;

      const outcome = captureFailure(pending).then((result) => {
        settled = true;

        return result;
      });

      try {
        await Effect.runPromise(Deferred.await(closing));
        expect(settled).toBe(false);
        Effect.runSync(Deferred.succeed(release, true));
        const error = await outcome;
        expect(error).toMatchObject({
          _tag: "EffectRpcQueryError",
          rpcTag: "watch",
          operation: operation === "coalesced" ? "live" : operation,
        });

        if (!isEffectRpcQueryError(error)) {
          throw new TypeError("Expected an RPC execution error");
        }

        expect(Cause.hasInterrupts(error.cause)).toBe(true);
        expect(
          error.cause.reasons.filter(
            (reason) => !Cause.isInterruptReason(reason)
          )
        ).toStrictEqual(releaseDefects.reasons);
        expect(queryClient.isFetching()).toBe(0);
      } finally {
        Effect.runSync(Deferred.succeed(release, true));
        await queryClient.cancelQueries();
        await outcome;
        queryClient.clear();
      }
    }
  );

  test("rejects an aborted snapshot before executing the query", async () => {
    const queryClient = new QueryClient();
    const controller = new AbortController();
    const reason = new Error("request already aborted");
    controller.abort(reason);
    let executions = 0;
    const subscriptions = trackSnapshotSubscriptions(queryClient);

    try {
      await expect(
        fetchStreamSnapshot(
          queryClient,
          {
            queryKey: ["aborted"],
            queryFn: async () => {
              executions += 1;

              return await Promise.resolve(1);
            },
          },
          { signal: controller.signal }
        )
      ).rejects.toBe(reason);
      expect(executions).toBe(0);
      expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
      expect(subscriptions.subscribe).not.toHaveBeenCalled();
    } finally {
      queryClient.clear();
      subscriptions.subscribe.mockRestore();
    }
  });

  test("finalizes a stream after its first new snapshot over cached history", async () => {
    const { finalized, options } = makeOpenHistory(["first-snapshot"]);
    const queryClient = new QueryClient();

    queryClient.setQueryData(options.queryKey, [1]);

    const subscriptions = trackSnapshotSubscriptions(queryClient);
    const capture = subscriptions.capture();

    try {
      await expect(
        fetchStreamSnapshot(queryClient, options)
      ).resolves.toStrictEqual([2]);
      expect({
        fetchStatus: queryClient.getQueryState(options.queryKey)?.fetchStatus,
        finalized: Deferred.isDoneUnsafe(finalized),
      }).toStrictEqual({ fetchStatus: "idle", finalized: true });
      capture.expectReleased();
    } finally {
      queryClient.clear();
      subscriptions.subscribe.mockRestore();
    }
  });

  test.each([
    { name: "without data", seeded: false },
    { name: "over cached data", seeded: true },
  ])("settles when cancelled before a value $name", async ({ seeded }) => {
    const started = Deferred.makeUnsafe<boolean>();
    const finalized = Deferred.makeUnsafe<boolean>();

    const source = Stream.fromEffect(
      Deferred.succeed(started, true).pipe(Effect.andThen(Effect.never))
    ).pipe(Stream.ensuring(Deferred.succeed(finalized, true)));

    const options = createRpcQueryUtils(watchGroup, {
      client: fakeFlatClient(watchGroup, () => source),
      keyPrefix: ["cancel-snapshot"],
    }).watch.streamedOptions({ maxChunks: "unbounded" });

    const queryClient = new QueryClient();

    if (seeded) {
      queryClient.setQueryData(options.queryKey, [0]);
    }

    const subscriptions = trackSnapshotSubscriptions(queryClient);
    const capture = subscriptions.capture();

    try {
      const outcome = captureFailure(fetchStreamSnapshot(queryClient, options));
      await Effect.runPromise(Deferred.await(started));
      expect(capture.unsubscribe).not.toHaveBeenCalled();
      await queryClient.cancelQueries({
        queryKey: options.queryKey,
        exact: true,
      });
      await expect(outcome).resolves.toMatchObject({
        message: "CancelledError",
        revert: true,
      });
      expect({
        fetchStatus: queryClient.getQueryState(options.queryKey)?.fetchStatus,
        finalized: Deferred.isDoneUnsafe(finalized),
      }).toStrictEqual({ fetchStatus: "idle", finalized: true });
      capture.expectReleased();
    } finally {
      queryClient.clear();
      subscriptions.subscribe.mockRestore();
    }
  });

  test.each([
    { name: "its own invalidation", seeded: true },
    { name: "the creation of its query", seeded: false },
  ])("handles an abort during $name", async ({ seeded }) => {
    const queryClient = new QueryClient();
    const queryKey = ["aborted-invalidation"];
    const controller = new AbortController();
    const reason = new Error("left the page");
    const unhandled = vi.fn<(error: Error) => void>();

    if (seeded) {
      queryClient.setQueryData(queryKey, 1);
    }

    const stop = queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type === "added" ||
        (event.type === "updated" && event.action.type === "invalidate")
      ) {
        controller.abort(reason);
      }
    });

    process.on("unhandledRejection", unhandled);

    try {
      await expect(
        fetchStreamSnapshot(
          queryClient,
          { queryKey, queryFn: () => 2 },
          { signal: controller.signal }
        )
      ).rejects.toBe(reason);
      await setImmediate();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
      stop();
      queryClient.clear();
    }
  });

  it.effect("lets the captured query refetch without an observer", () =>
    Effect.gen(function* refetchesCapturedQuery() {
      let runs = 0;

      const rpc = yield* makeWatchUtils(
        () =>
          Stream.sync(() => {
            runs += 1;

            return runs;
          }),
        ["refetched-snapshot"]
      );

      const options = rpc.watch.liveOptions();
      const queryClient = yield* makeQueryClient();

      yield* Effect.promise(async () => {
        await fetchStreamSnapshot(queryClient, options);
        await queryClient.refetchQueries({ queryKey: options.queryKey });
      });
      expect(queryClient.getQueryState(options.queryKey)).toMatchObject({
        data: 2,
        fetchStatus: "idle",
      });
    })
  );

  describe.each([
    { name: "ends empty", first: Stream.empty },
    { name: "fails", first: Stream.die(new Error("stream failed")) },
  ])("a refetch as soon as the stream $name", ({ first }) => {
    it.effect("keeps running when a cache callback starts it", () =>
      Effect.gen(function* refetchesFromCallback() {
        expect(yield* refetchAfterSnapshot("callback", first)).toMatchObject({
          data: [2],
          fetchStatus: "idle",
        });
      })
    );

    it.effect("keeps running when an earlier subscriber starts it", () =>
      Effect.gen(function* refetchesFromSubscriber() {
        expect(yield* refetchAfterSnapshot("subscriber", first)).toMatchObject({
          data: [2],
          fetchStatus: "idle",
        });
      })
    );
  });

  it.effect(
    "keeps a refetch that an earlier subscriber starts on the value",
    () =>
      Effect.gen(function* refetchesOnPublication() {
        expect(
          yield* refetchAfterSnapshot("subscriber", Stream.make(1))
        ).toMatchObject({ data: [2], fetchStatus: "idle" });
      })
  );

  describe("a fetch that the snapshot does not own", () => {
    const queryKey = ["owned-snapshot"];

    it.effect("keeps a refetch that follows a cancellation", () =>
      Effect.gen(function* refetchesAfterCancellation() {
        const { queryFn, release, signals, started } = makeRuns();
        const queryClient = yield* makeQueryClient();
        queryClient.setQueryData(queryKey, 0);

        yield* Effect.promise(async () => {
          const outcome = captureFailure(
            fetchStreamSnapshot(queryClient, { queryKey, queryFn })
          );

          await started.promise;
          void queryClient.cancelQueries({ queryKey });
          const refetched = queryClient.refetchQueries({ queryKey });
          await expect(outcome).resolves.toBeInstanceOf(CancelledError);
          release.open();
          await refetched;
        });

        expect({
          aborted: signals.map((signal) => signal.aborted),
          data: queryClient.getQueryData(queryKey),
        }).toStrictEqual({ aborted: [true, false], data: 2 });
      })
    );

    it.effect("keeps a new query after the captured one is removed", () =>
      Effect.gen(function* fetchesAfterRemoval() {
        const { queryFn, release, signals, started } = makeRuns();
        const queryClient = yield* makeQueryClient();

        yield* Effect.promise(async () => {
          const outcome = captureFailure(
            fetchStreamSnapshot(queryClient, { queryKey, queryFn })
          );

          await started.promise;
          queryClient.removeQueries({ queryKey });
          const fetched = queryClient.query({ queryKey, queryFn });
          await expect(outcome).resolves.toBeInstanceOf(CancelledError);
          release.open();
          await expect(fetched).resolves.toBe(2);
        });

        expect(signals.map((signal) => signal.aborted)).toStrictEqual([
          true,
          false,
        ]);
      })
    );

    it.effect("refuses a query that its own invalidation refetches", () =>
      Effect.gen(function* refetchesOnInvalidation() {
        const queryClient = yield* makeQueryClient();
        const { queryFn, release, signals } = makeRuns();
        queryClient.setQueryData(queryKey, 0);
        let fetched: Promise<number> | undefined;

        const stop = queryClient.getQueryCache().subscribe((event) => {
          if (event.type === "updated" && event.action.type === "invalidate") {
            fetched = queryClient.query({
              queryKey,
              queryFn: async ({ signal }) => {
                signals.push(signal);
                await release.promise;

                return 5;
              },
            });
          }
        });

        yield* Effect.promise(async () => {
          await expect(
            fetchStreamSnapshot(queryClient, { queryKey, queryFn })
          ).rejects.toThrow("idle query without observers");
          release.open();
          await expect(fetched).resolves.toBe(5);
        });
        stop();
        expect(signals.map((signal) => signal.aborted)).toStrictEqual([false]);
      })
    );

    it.effect(
      "refuses a query that a subscriber fetches when it is added",
      () =>
        Effect.gen(function* fetchesOnAdded() {
          const queryClient = yield* makeQueryClient();
          const release = gate();
          const queryFn = vi.fn<() => number>(() => 1);
          let fetched: Promise<number> | undefined;

          const stop = queryClient.getQueryCache().subscribe((event) => {
            if (event.type === "added") {
              fetched = queryClient.query({
                queryKey,
                queryFn: async () => {
                  await release.promise;

                  return 5;
                },
              });
            }
          });

          yield* Effect.promise(async () => {
            await expect(
              fetchStreamSnapshot(queryClient, { queryKey, queryFn })
            ).rejects.toThrow("idle query without observers");
            release.open();
            await expect(fetched).resolves.toBe(5);
          });
          stop();
          expect(queryFn).not.toHaveBeenCalled();
        })
    );

    it.effect(
      "refuses a query that a subscriber removes when it is added",
      () =>
        Effect.gen(function* removesOnAdded() {
          const queryClient = yield* makeQueryClient();
          const queryFn = vi.fn<() => number>(() => 1);

          const stop = queryClient.getQueryCache().subscribe((event) => {
            if (event.type === "added") {
              queryClient.removeQueries({ queryKey });
            }
          });

          yield* Effect.promise(async () => {
            await expect(
              fetchStreamSnapshot(queryClient, { queryKey, queryFn })
            ).rejects.toThrow("a query that stays cached");
          });
          stop();
          expect(queryFn).not.toHaveBeenCalled();
        })
    );

    it.effect("returns the value although a subscriber cancels on it", () =>
      Effect.gen(function* cancelsOnPublication() {
        const queryClient = yield* makeQueryClient();

        const rpc = yield* makeWatchUtils(
          () => Stream.make(1).pipe(Stream.concat(Stream.never)),
          ["cancelled-publication"]
        );

        const options = rpc.watch.liveOptions();
        queryClient.setQueryData(options.queryKey, 0);

        const stop = queryClient.getQueryCache().subscribe((event) => {
          if (event.type === "updated" && event.action.type === "success") {
            void queryClient.cancelQueries({ queryKey: options.queryKey });
          }
        });

        yield* Effect.promise(async () => {
          await expect(fetchStreamSnapshot(queryClient, options)).resolves.toBe(
            1
          );
        });
        stop();
      })
    );

    describe.each([
      { name: "failure", first: Stream.die(new Error("stream failed")) },
      { name: "success", first: Stream.make(1) },
    ])("a snapshot that a subscriber starts on a $name", ({ first }) => {
      it.effect("returns its own value", () =>
        Effect.gen(function* capturesAfterFetch() {
          const queryClient = yield* makeQueryClient();
          let runs = 0;

          const rpc = yield* makeWatchUtils(
            () =>
              Stream.suspend(() => {
                runs += 1;

                return runs === 1
                  ? first
                  : Stream.make(runs).pipe(Stream.concat(Stream.never));
              }),
            ["nested-snapshot"]
          );

          const options = rpc.watch.liveOptions({ retry: false });
          let snapshot: Promise<number> | undefined;

          const stop = queryClient.getQueryCache().subscribe((event) => {
            if (
              event.type === "updated" &&
              ["error", "success"].includes(event.action.type) &&
              queryClient.isFetching() === 0
            ) {
              snapshot ??= fetchStreamSnapshot(queryClient, options);
            }
          });

          yield* Effect.promise(async () => {
            await queryClient.query(options).catch(noop);
            await expect(snapshot).resolves.toBe(2);
          });
          stop();
          expect(queryClient.isFetching()).toBe(0);
        })
      );
    });

    it.effect("ignores the publication of a refetch after its own fetch", () =>
      Effect.gen(function* publishesAfterEnd() {
        const queryClient = yield* makeQueryClient();
        let refetched: Promise<number> | undefined;

        const stop = queryClient.getQueryCache().subscribe((event) => {
          if (event.type === "updated" && event.action.type === "success") {
            refetched ??= queryClient.query({
              queryKey,
              queryFn: () => {
                queryClient.setQueryData(queryKey, 9);

                return 9;
              },
            });
          }
        });

        yield* Effect.promise(async () => {
          await expect(
            fetchStreamSnapshot(queryClient, { queryKey, queryFn: () => 1 })
          ).resolves.toBe(1);
          await expect(refetched).resolves.toBe(9);
        });
        stop();
      })
    );

    it.effect("ignores data that a subscriber writes after a failure", () =>
      Effect.gen(function* writesAfterFailure() {
        const queryClient = yield* makeQueryClient();
        const failed = new Error("stream failed");

        const stop = queryClient.getQueryCache().subscribe((event) => {
          if (event.type === "updated" && event.action.type === "error") {
            queryClient.setQueryData(queryKey, 7);
          }
        });

        yield* Effect.promise(async () => {
          await expect(
            fetchStreamSnapshot(queryClient, {
              queryKey,
              queryFn: () => {
                throw failed;
              },
            })
          ).rejects.toBe(failed);
        });
        stop();
        expect(queryClient.getQueryData(queryKey)).toBe(7);
      })
    );

    it.effect("ignores the failure of a refetch while it cleans up", () =>
      Effect.gen(function* failsRefetchDuringCleanup() {
        const queryClient = yield* makeQueryClient();
        const cleaned = gate();
        let runs = 0;

        yield* Effect.promise(async () => {
          const snapshot = fetchStreamSnapshot(queryClient, {
            queryKey,
            queryFn: async () => {
              runs += 1;

              if (runs === 2) {
                throw new Error("refetch failed");
              }

              queryClient.setQueryData(queryKey, 1);
              await cleaned.promise;

              return 1;
            },
          });

          await queryClient.refetchQueries({ queryKey });
          expect(queryClient.getQueryState(queryKey)?.status).toBe("error");
          cleaned.open();
          await expect(snapshot).resolves.toBe(1);
        });
      })
    );

    it.effect("leaves a refetch that replaces its paused fetch alone", () =>
      Effect.gen(function* replacesPausedFetch() {
        const queryClient = yield* makeQueryClient();
        queryClient.setQueryData(queryKey, 0);
        onlineManager.setOnline(false);

        yield* Effect.promise(async () => {
          const outcome = captureFailure(
            fetchStreamSnapshot(queryClient, { queryKey, queryFn: () => 1 })
          );

          const refetched = queryClient
            .getQueryCache()
            .find({ queryKey })
            ?.fetch(undefined, { cancelRefetch: true });

          await expect(outcome).resolves.toBeInstanceOf(CancelledError);
          onlineManager.setOnline(true);
          queryClient.getQueryCache().onOnline();
          await expect(refetched).resolves.toBe(1);
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              onlineManager.setOnline(true);
            })
          )
        );
      })
    );
  });

  it.effect("stops a run that its persister leaves behind", () =>
    Effect.gen(function* abandonsRun() {
      const queryClient = yield* makeQueryClient();
      let aborted = false;

      yield* Effect.promise(async () => {
        await expect(
          fetchStreamSnapshot(queryClient, {
            queryKey: ["racing-persister"],
            queryFn: async ({ signal }) => {
              await once(signal, "abort");
              ({ aborted } = signal);
              signal.throwIfAborted();

              return 1;
            },
            persister: async (run, context) =>
              await Promise.race([run(context), Promise.resolve(8)]),
          })
        ).resolves.toBe(8);
      });
      expect(aborted).toBe(true);
    })
  );

  it.effect("returns restored data after a failed attempt", () =>
    Effect.gen(function* restoresOnRetry() {
      const queryClient = yield* makeQueryClient();
      let attempts = 0;

      yield* Effect.promise(async () => {
        await expect(
          fetchStreamSnapshot(queryClient, {
            queryKey: ["retried-persister"],
            retry: 1,
            retryDelay: 0,
            queryFn: (): number => {
              throw new Error("first attempt failed");
            },
            persister: async (run, context) => {
              attempts += 1;

              return attempts === 1 ? await run(context) : 8;
            },
          })
        ).resolves.toBe(8);
      });
    })
  );

  it.effect("returns data that a persister falls back to", () =>
    Effect.gen(function* fallsBack() {
      const queryClient = yield* makeQueryClient();

      yield* Effect.promise(async () => {
        await expect(
          fetchStreamSnapshot(queryClient, {
            queryKey: ["fallback-persister"],
            queryFn: (): number => {
              throw new Error("offline");
            },
            persister: async (run, context) => {
              try {
                return await run(context);
              } catch {
                return 8;
              }
            },
          })
        ).resolves.toBe(8);
      });
    })
  );

  it.effect("gives the query its own options back", () =>
    Effect.gen(function* restoresOptions() {
      const queryClient = yield* makeQueryClient();
      const queryKey = ["restored-options"];
      const queryFn = vi.fn<() => number>(() => 1);

      yield* Effect.promise(async () => {
        await fetchStreamSnapshot(queryClient, {
          queryKey,
          queryFn,
          persister: runDirectly,
          select: String,
        });
      });

      expect(
        queryClient.getQueryCache().find({ queryKey })?.options
      ).toMatchObject({ queryFn, persister: runDirectly, select: String });
    })
  );

  it.effect("ignores the interruption of a generated query", () =>
    Effect.gen(function* interruptsGeneratedQuery() {
      const queryClient = yield* makeQueryClient();

      const user = { id: 1, locale: "en", name: "Ada" };

      const rpc = createRpcQueryUtils(group, {
        client: fakeFlatClient(group, () => Effect.never),
        keyPrefix: ["interrupted-snapshot"],
      });

      yield* Effect.promise(async () => {
        await expect(
          fetchStreamSnapshot(queryClient, {
            ...rpc.users.get.queryOptions({ input: { id: 1 } }),
            persister: async (run, context) =>
              await Promise.race([run(context), Promise.resolve(user)]),
          })
        ).resolves.toBe(user);
      });
    })
  );

  it.effect("returns its value when the source rejects on the abort", () =>
    Effect.gen(function* rejectsOnAbort() {
      const queryClient = yield* makeQueryClient();
      const queryKey = ["aborted-source"];

      yield* Effect.promise(async () => {
        await expect(
          fetchStreamSnapshot(queryClient, {
            queryKey,
            queryFn: async ({ signal }) => {
              queryClient.setQueryData(queryKey, 1);
              await once(new EventTarget(), "never", { signal });

              return 2;
            },
          })
        ).resolves.toBe(1);
      });
    })
  );

  it.effect("returns its value when the abort cancels a nested query", () =>
    Effect.gen(function* cancelsNestedQuery() {
      const queryClient = yield* makeQueryClient();
      const queryKey = ["outer-query"];
      const nestedKey = ["nested-query"];
      const hold = gate();

      yield* Effect.promise(async () => {
        await expect(
          fetchStreamSnapshot(queryClient, {
            queryKey,
            queryFn: async ({ signal }) => {
              signal.addEventListener("abort", () => {
                void queryClient.cancelQueries({ queryKey: nestedKey });
              });

              const nested = queryClient.query({
                queryKey: nestedKey,
                queryFn: async () => {
                  await hold.promise;

                  return 2;
                },
              });

              queryClient.setQueryData(queryKey, 1);

              return await nested;
            },
          })
        ).resolves.toBe(1);
      });
    })
  );

  describe.each([
    { name: "without a persister", persisted: {} },
    { name: "through a persister", persisted: { persister: runDirectly } },
  ])("a refetch during a synchronous value $name", ({ persisted }) => {
    it.effect("keeps running", () =>
      Effect.gen(function* refetchesDuringPublication() {
        const queryClient = yield* makeQueryClient();
        const queryKey = ["synchronous-value"];
        const signals: AbortSignal[] = [];
        const release = gate();
        let refetched: Promise<void> | undefined;

        const stop = queryClient.getQueryCache().subscribe((event) => {
          if (event.type === "updated" && event.action.type === "success") {
            refetched ??= queryClient.refetchQueries({ queryKey });
          }
        });

        yield* Effect.promise(async () => {
          await expect(
            fetchStreamSnapshot(queryClient, {
              ...persisted,
              queryKey,
              queryFn: async ({ signal }) => {
                signals.push(signal);

                if (signals.length === 1) {
                  queryClient.setQueryData(queryKey, 1);
                } else {
                  await release.promise;
                }

                return signals.length;
              },
            })
          ).resolves.toBe(1);
          release.open();
          await refetched;
        });
        stop();
        expect({
          aborted: signals.map((signal) => signal.aborted),
          data: queryClient.getQueryData(queryKey),
        }).toStrictEqual({ aborted: [true, false], data: 2 });
      })
    );
  });

  it.effect("applies select once to a publication", () =>
    Effect.gen(function* selectsOnce() {
      const queryClient = yield* makeQueryClient();
      const queryKey = ["selected-snapshot"];
      const select = vi.fn<(value: number) => string>(String);

      yield* Effect.promise(async () => {
        await expect(
          fetchStreamSnapshot(queryClient, {
            queryKey,
            queryFn: ({ signal }) => {
              queryClient.setQueryData(queryKey, 1);
              signal.throwIfAborted();

              return 2;
            },
            select,
          })
        ).resolves.toBe("1");
      });
      expect(select).toHaveBeenCalledOnce();
    })
  );

  it.effect("lets the query refetch while the capture still cleans up", () =>
    Effect.gen(function* refetchesDuringCleanup() {
      const cleaning = gate();
      const cleaned = gate();
      let runs = 0;

      const rpc = yield* makeWatchUtils(
        () =>
          Stream.sync(() => {
            runs += 1;

            return runs;
          }).pipe(
            Stream.concat(Stream.never),
            Stream.ensuring(
              Effect.promise(async () => {
                cleaning.open();
                await cleaned.promise;
              })
            ),
            Stream.takeUntil((run) => run === 2)
          ),
        ["refetched-during-cleanup"]
      );

      const options = rpc.watch.liveOptions();
      const queryClient = yield* makeQueryClient();

      yield* Effect.promise(async () => {
        const captured = fetchStreamSnapshot(queryClient, options);
        await cleaning.promise;

        const refetched = queryClient.refetchQueries({
          queryKey: options.queryKey,
        });

        cleaned.open();
        await expect(captured).resolves.toBe(1);
        await refetched;
      });
      expect(queryClient.getQueryState(options.queryKey)).toMatchObject({
        data: 2,
        fetchStatus: "idle",
      });
    })
  );

  test("takes a fresh snapshot after a cached error", async () => {
    const { finalized, options } = makeOpenHistory(["recover-snapshot"]);
    const queryClient = new QueryClient();
    const failure = new Error("first request failed");
    const subscriptions = trackSnapshotSubscriptions(queryClient);
    const failedCapture = subscriptions.capture();

    try {
      await expect(
        fetchStreamSnapshot(queryClient, {
          ...options,
          queryFn: () => {
            throw failure;
          },
        })
      ).rejects.toBe(failure);
      expect(queryClient.getQueryState(options.queryKey)).toMatchObject({
        status: "error",
        fetchStatus: "idle",
      });
      failedCapture.expectReleased();

      const recoveredCapture = subscriptions.capture();
      await expect(
        fetchStreamSnapshot(queryClient, options)
      ).resolves.toStrictEqual([2]);
      expect(Deferred.isDoneUnsafe(finalized)).toBe(true);
      recoveredCapture.expectReleased();
    } finally {
      queryClient.clear();
      subscriptions.subscribe.mockRestore();
    }
  });
});
