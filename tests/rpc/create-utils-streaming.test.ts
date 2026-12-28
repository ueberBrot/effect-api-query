import { describe, expect, it, vi } from "@effect/vitest";
import {
  CancelledError,
  QueryClient,
  QueryObserver,
  skipToken,
} from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Predicate from "effect/Predicate";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  configureUtils,
  createRpcQueryUtils,
  EffectRpcQueryEmptyStreamError,
  EffectRpcQueryError,
  isEffectRpcQueryError,
} from "#effect-api-query";

import { captureFailure } from "../fixtures/async";
import {
  makeRpcTestClient,
  makeWatchUtils,
  watchGroup,
} from "../fixtures/effect-rpc";
import { fakeFlatClient, fakeRunner } from "../fixtures/fake-clients";
import { makeQueryClient } from "../fixtures/query-cache";
import {
  finalizerStyles,
  releaseDefects,
  withFinalizer,
} from "../fixtures/stream-finalizers";

describe("createRpcQueryUtils streaming execution", () => {
  it.effect(
    "accumulates stream elements and publishes the latest live value",
    () =>
      Effect.gen(function* accumulateAndPublishLive() {
        const Watch = Rpc.make("events.watch", {
          payload: {
            channel: Schema.String,
            locale: Schema.String.pipe(
              Schema.optionalKey,
              Schema.withConstructorDefault(Effect.succeed("en"))
            ),
          },
          success: Schema.String,
          stream: true,
        });

        const streamGroup = RpcGroup.make(Watch);

        const client = yield* makeRpcTestClient(streamGroup, {
          "events.watch": ({
            channel,
            locale = "en",
          }: {
            readonly channel: string;
            readonly locale?: string;
          }) =>
            Stream.make(
              `${channel}:${locale}:first`,
              `${channel}:${locale}:second`
            ),
        });

        const queryClient = new QueryClient();

        const utils = createRpcQueryUtils(streamGroup, {
          client,
          keyPrefix: ["app"] as const,
        });

        const streamed = yield* Effect.promise(
          async () =>
            await queryClient.query(
              utils.events.watch.streamedOptions({
                maxChunks: "unbounded",
                input: { channel: "news" },
              })
            )
        );

        const live = yield* Effect.promise(
          async () =>
            await queryClient.query(
              utils.events.watch.liveOptions({ input: { channel: "news" } })
            )
        );

        expect(streamed).toStrictEqual(["news:en:first", "news:en:second"]);
        expect(live).toBe("news:en:second");
        expect(
          utils.events.watch.streamedKey({
            input: { channel: "news" },
            maxChunks: "unbounded",
          })
        ).toStrictEqual(
          utils.events.watch.streamedKey({
            input: { channel: "news", locale: "en" },
            maxChunks: "unbounded",
          })
        );
        expect(
          utils.events.watch.streamedKey({
            input: { channel: "news" },
            maxChunks: "unbounded",
          })
        ).not.toStrictEqual(
          utils.events.watch.liveKey({ input: { channel: "news" } })
        );
        expect(
          Object.isFrozen(
            utils.events.watch.streamedKey({
              input: { channel: "news" },
              maxChunks: "unbounded",
            })
          )
        ).toBe(true);
      })
  );

  it.effect("clears seeded RPC history before a reset refetch fails", () =>
    Effect.gen(function* clearSeededRpcHistory() {
      const started = yield* Deferred.make<boolean>();
      const fail = yield* Deferred.make<boolean>();

      const Watch = Rpc.make("events.watch", {
        success: Schema.Finite,
        error: Schema.String,
        stream: true,
      });

      const group = RpcGroup.make(Watch);
      let refetch = false;

      const client = yield* makeRpcTestClient(group, {
        "events.watch": () =>
          refetch
            ? Stream.fromEffect(
                Deferred.succeed(started, true).pipe(
                  Effect.andThen(Deferred.await(fail)),
                  Effect.andThen(Effect.fail("refetch failed"))
                )
              )
            : Stream.make(1),
      });

      const options = createRpcQueryUtils(group, {
        client,
      }).events.watch.streamedOptions({
        initialData: [9],
        maxChunks: 2,
        refetchOnMount: false,
        retry: false,
      });

      const queryClient = new QueryClient();
      const observer = new QueryObserver(queryClient, options);
      const stop = observer.subscribe(() => {});

      try {
        expect(
          yield* Effect.promise(async () => await queryClient.query(options))
        ).toStrictEqual([9, 1]);
        refetch = true;
        const pending = observer.refetch();
        yield* Deferred.await(started);
        expect(observer.getCurrentResult()).toMatchObject({
          status: "pending",
          fetchStatus: "fetching",
          data: undefined,
        });
        expect(queryClient.getQueryData(options.queryKey)).toBeUndefined();

        yield* Deferred.succeed(fail, true);
        const failed = yield* Effect.promise(async () => await pending);
        expect({
          status: failed.status,
          fetchStatus: failed.fetchStatus,
          data: failed.data,
          cached: queryClient.getQueryData(options.queryKey),
        }).toStrictEqual({
          status: "error",
          fetchStatus: "idle",
          data: undefined,
          cached: undefined,
        });
        expect(failed.error).toBeInstanceOf(EffectRpcQueryError);
      } finally {
        stop();
        queryClient.clear();
      }
    })
  );

  it.effect("keeps the last live value until a reconnected stream emits", () =>
    Effect.gen(function* keepLastLiveValue() {
      const started = yield* Deferred.make<boolean>();
      const finish = yield* Deferred.make<boolean>();
      const release = yield* Deferred.make<boolean>();

      const Watch = Rpc.make("events.watch", {
        success: Schema.String,
        stream: true,
      });

      const group = RpcGroup.make(Watch);
      let run = 0;

      const client = yield* makeRpcTestClient(group, {
        "events.watch": () => {
          run += 1;

          if (run === 1) {
            return Stream.make("first");
          }

          return run === 2
            ? Stream.die("connection dropped")
            : Stream.fromEffect(
                Deferred.succeed(started, true).pipe(
                  Effect.andThen(Deferred.await(release)),
                  Effect.as("second")
                )
              ).pipe(
                Stream.concat(Stream.fromEffectDrain(Deferred.await(finish)))
              );
        },
      });

      const options = createRpcQueryUtils(group, {
        client,
      }).events.watch.liveOptions({
        initialData: () => "seed",
        refetchOnMount: false,
        retry: 1,
        retryDelay: 0,
      });

      const queryClient = new QueryClient();
      const observer = new QueryObserver(queryClient, options);
      const stop = observer.subscribe(() => {});

      try {
        yield* Effect.promise(async () => await observer.refetch());
        expect(queryClient.getQueryData(options.queryKey)).toBe("first");
        const pending = observer.refetch();
        yield* Deferred.await(started);
        expect(queryClient.getQueryState(options.queryKey)).toMatchObject({
          data: "first",
          fetchFailureCount: 1,
          fetchStatus: "fetching",
          status: "success",
        });
        yield* Deferred.succeed(release, true);
        yield* Effect.promise(async () => {
          await vi.waitFor(() => {
            expect(queryClient.getQueryState(options.queryKey)).toMatchObject({
              data: "second",
              fetchFailureCount: 0,
              fetchFailureReason: null,
              fetchStatus: "fetching",
            });
          });
        });
        yield* Deferred.succeed(finish, true);
        const settled = yield* Effect.promise(async () => await pending);
        expect(settled.data).toBe("second");
      } finally {
        stop();
        queryClient.clear();
      }
    })
  );

  it.effect("keeps the last live value in a refetch after a final error", () =>
    Effect.gen(function* refetchAfterError() {
      const release = yield* Deferred.make<boolean>();
      const started = yield* Deferred.make<boolean>();
      let run = 0;

      const { watch } = yield* makeWatchUtils(() => {
        run += 1;

        return run === 1
          ? Stream.succeed(7).pipe(Stream.concat(Stream.die("dropped")))
          : Stream.fromEffect(
              Deferred.succeed(started, true).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.as(8)
              )
            );
      }, ["refetch-after-error"]);

      const queryClient = yield* makeQueryClient();
      const options = watch.liveOptions({ retry: false });

      yield* Effect.promise(
        async () =>
          await captureFailure(queryClient.query({ ...options, staleTime: 0 }))
      );
      expect(queryClient.getQueryState(options.queryKey)).toMatchObject({
        data: 7,
        status: "error",
      });
      const refetched = queryClient.refetchQueries({ type: "all" });
      yield* Deferred.await(started);
      expect(queryClient.getQueryState(options.queryKey)).toMatchObject({
        data: 7,
        fetchStatus: "fetching",
        status: "error",
      });
      yield* Deferred.succeed(release, true);
      yield* Effect.promise(async () => {
        await refetched;
      });
      expect(queryClient.getQueryState(options.queryKey)).toMatchObject({
        data: 8,
        status: "success",
      });
    })
  );

  describe.each([
    {
      name: "cancels",
      act: async (queryClient: QueryClient) => {
        await queryClient.cancelQueries();
      },
      data: 7,
    },
    {
      name: "resets",
      act: async (queryClient: QueryClient) => {
        await queryClient.resetQueries();
      },
      data: undefined,
    },
  ])(
    "when an observer $name the query as a retry recovers",
    ({ act, data }) => {
      it.effect("drops the value of that retry", () =>
        Effect.gen(function* dropCancelledRetry() {
          const closed = yield* Deferred.make<boolean>();
          let run = 0;

          const { watch } = yield* makeWatchUtils(() => {
            run += 1;

            if (run === 1) {
              return Stream.die("connection dropped");
            }

            return run === 2
              ? Stream.succeed(8).pipe(
                  Stream.concat(Stream.never),
                  Stream.ensuring(Deferred.succeed(closed, true))
                )
              : Stream.never;
          }, ["cancelled-retry"]);

          const queryClient = yield* makeQueryClient();
          const options = watch.liveOptions({ retry: 1, retryDelay: 0 });
          queryClient.setQueryData(options.queryKey, 7);
          const observer = new QueryObserver(queryClient, options);
          let failed = false;

          yield* Effect.acquireRelease(
            Effect.sync(() =>
              observer.subscribe(({ failureCount }) => {
                if (failed && failureCount === 0) {
                  failed = false;
                  void act(queryClient);
                }

                failed ||= failureCount > 0;
              })
            ),
            (stop) => Effect.sync(stop)
          );
          yield* Deferred.await(closed);
          expect(queryClient.getQueryData(options.queryKey)).toBe(data);
        })
      );
    }
  );

  it.effect(
    "fails an empty live stream with its documented package error",
    () =>
      Effect.gen(function* rejectEmptyLiveStream() {
        const Empty = Rpc.make("events.empty", {
          success: Schema.String,
          stream: true,
        });

        const streamGroup = RpcGroup.make(Empty);

        const client = yield* makeRpcTestClient(streamGroup, {
          "events.empty": () => Stream.empty,
        });

        const utils = createRpcQueryUtils(streamGroup, {
          client,
          keyPrefix: ["app"] as const,
        });

        const error = yield* Effect.promise(
          async () =>
            await captureFailure(
              new QueryClient({
                defaultOptions: { queries: { retry: false } },
              }).query(utils.events.empty.liveOptions())
            )
        );

        expect(error).toStrictEqual(
          expect.objectContaining({
            _tag: "EffectRpcQueryEmptyStreamError",
            rpcTag: "events.empty",
          })
        );
        expect(error).toBeInstanceOf(EffectRpcQueryEmptyStreamError);
      })
  );

  describe("aborts an in-flight coalesced RPC live query before its first emission", () => {
    it.effect("settles cleanly without throwing an empty-stream error", () =>
      Effect.gen(function* abortRpcLiveBeforeFirstEmission() {
        const started = yield* Deferred.make<boolean>();
        const finalized = yield* Deferred.make<boolean>();

        let executionError: unknown;
        const executionDone = yield* Deferred.make<boolean>();
        const runPromise = Effect.runPromiseWith(yield* Effect.context());

        const utils = configureUtils(
          yield* makeWatchUtils(
            () =>
              Stream.fromEffect(
                Deferred.succeed(started, true).pipe(
                  Effect.andThen(Effect.never)
                )
              ).pipe(Stream.ensuring(Deferred.succeed(finalized, true))),
            ["abort-rpc-live"]
          ),
          {
            live: {
              interceptors: [
                async ({ next }) => {
                  try {
                    return await next();
                  } catch (error) {
                    executionError = error;
                    throw error;
                  } finally {
                    await runPromise(Deferred.succeed(executionDone, true));
                  }
                },
              ],
            },
          }
        );

        const queryClient = yield* makeQueryClient({
          defaultOptions: { queries: { retry: false } },
        });

        const options = utils.watch.liveOptions({ coalesceMs: 100 });

        const pending = queryClient.query(options);
        yield* Deferred.await(started);
        yield* Effect.promise(async () => {
          await queryClient.cancelQueries({ queryKey: options.queryKey });
        });

        const queryError = yield* Effect.promise(
          async () => await captureFailure(pending)
        );

        yield* Deferred.await(finalized);
        yield* Deferred.await(executionDone);
        expect(queryError).toBeInstanceOf(CancelledError);
        expect(executionError).toBeUndefined();
        expect(queryClient.getQueryData(options.queryKey)).toBeUndefined();
      })
    );

    it.effect(
      "settles cleanly when an abort arrives after the first pull completes empty",
      () => {
        const controller = new AbortController();

        return Effect.gen(function* abortEmptyLiveStream() {
          const { watch } = yield* makeWatchUtils(
            () =>
              Stream.unwrap(
                Effect.sync(() => {
                  queueMicrotask(() => {
                    controller.abort();
                  });

                  return Stream.empty;
                })
              ),
            ["abort-empty-live"]
          );

          const { queryFn, queryKey } = watch.liveOptions({ coalesceMs: 100 });
          const queryClient = yield* makeQueryClient();

          if (!Predicate.isFunction(queryFn)) {
            throw new TypeError("Expected a callable stream query function");
          }

          const result = yield* Effect.promise(
            async () =>
              await queryFn({
                client: queryClient,
                queryKey,
                signal: controller.signal,
                meta: undefined,
              })
          );

          expect({
            result,
            aborted: controller.signal.aborted,
          }).toStrictEqual({
            result: null,
            aborted: true,
          });
        });
      }
    );
  });

  it.effect("preserves stream, RPC, and defect Causes", () =>
    Effect.gen(function* preserveStreamCauses() {
      const Declared = Rpc.make("events.declared", {
        success: Schema.String,
        error: Schema.Literal("stream-failure"),
        stream: true,
      }).setError(Schema.Literal("rpc-failure"));

      const StreamFailure = Rpc.make("events.stream-failure", {
        success: Schema.String,
        error: Schema.Literal("stream-failure"),
        stream: true,
      });

      const Defect = Rpc.make("events.defect", {
        success: Schema.String,
        stream: true,
      });

      const streamGroup = RpcGroup.make(Declared, StreamFailure, Defect);
      const defect = new Error("stream defect");

      const client = yield* makeRpcTestClient(streamGroup, {
        "events.declared": () => Stream.fail("rpc-failure" as const),
        "events.defect": () => Stream.die(defect),
        "events.stream-failure": () => Stream.fail("stream-failure" as const),
      });

      const utils = createRpcQueryUtils(streamGroup, {
        client,
        keyPrefix: ["app"] as const,
      });

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });

      const cases = [
        {
          direct: yield* Effect.exit(
            Stream.runCollect(client("events.declared", undefined))
          ),
          fetch: async () =>
            await queryClient.query(
              utils.events.declared.streamedOptions({ maxChunks: "unbounded" })
            ),
          operation: "streamed",
          tag: "events.declared",
        },
        {
          direct: yield* Effect.exit(
            Stream.runCollect(client("events.stream-failure", undefined))
          ),
          fetch: async () =>
            await queryClient.query(
              utils.events["stream-failure"].streamedOptions({
                maxChunks: "unbounded",
              })
            ),
          operation: "streamed",
          tag: "events.stream-failure",
        },
        {
          direct: yield* Effect.exit(
            Stream.runCollect(client("events.defect", undefined))
          ),
          fetch: async () =>
            await queryClient.query(utils.events.defect.liveOptions()),
          operation: "live",
          tag: "events.defect",
        },
      ] as const;

      for (const { direct, fetch, operation, tag } of cases) {
        if (Exit.isSuccess(direct)) {
          throw new Error(`Expected ${tag} to fail`);
        }

        const error = yield* Effect.promise(
          async () => await captureFailure(fetch())
        );

        expect(error).toBeInstanceOf(EffectRpcQueryError);
        expect(error).toMatchObject({ operation, rpcTag: tag });

        if (!isEffectRpcQueryError(error)) {
          throw new Error("Expected RPC execution error");
        }

        expect(Equal.equals(error.cause, direct.cause)).toBe(true);
      }
    })
  );

  it.effect(
    "preserves independent interruption and mixed Causes from an official client",
    () =>
      Effect.gen(function* preserveInterruptionCauses() {
        const defect = new Error("stream defect");

        const causes = [
          Cause.interrupt(42),
          Cause.combine(Cause.interrupt(42), Cause.die(defect)),
        ] as const;

        let [currentCause] = causes;

        const client = yield* makeRpcTestClient(watchGroup, {
          watch: () => Stream.failCause(currentCause),
        });

        const utils = createRpcQueryUtils(watchGroup, {
          client,
          keyPrefix: ["interrupt"],
        });

        const queryClient = yield* makeQueryClient({
          defaultOptions: { queries: { retry: false } },
        });

        for (const cause of causes) {
          currentCause = cause;

          const direct = yield* Effect.exit(
            Stream.runCollect(client("watch", undefined))
          );

          if (Exit.isSuccess(direct)) {
            throw new TypeError("Expected a failed client stream");
          }

          const error = yield* Effect.promise(
            async () =>
              await captureFailure(queryClient.query(utils.watch.liveOptions()))
          );

          expect(error).toBeInstanceOf(EffectRpcQueryError);
          expect(error).toMatchObject({
            rpcTag: "watch",
            operation: "live",
          });

          if (!isEffectRpcQueryError(error)) {
            throw new TypeError("Expected an RPC execution error");
          }

          expect(error.cause).toStrictEqual(direct.cause);
        }
      })
  );

  for (const operation of ["live", "streamed"] as const) {
    it.effect(
      `preserves a settled ${operation} failure when publishing the final batch triggers cancellation`,
      () => {
        const controller = new AbortController();

        return Effect.gen(function* preservesSettledFailure() {
          const failure = new Error("stream failed");

          const source = Stream.make(1, 2).pipe(
            Stream.concat(Stream.die(failure))
          );

          const client = yield* makeRpcTestClient(watchGroup, {
            watch: () => source,
          });

          const rpc = createRpcQueryUtils(watchGroup, { client });

          const options =
            operation === "live"
              ? rpc.watch.liveOptions({ coalesceMs: 10_000 })
              : rpc.watch.streamedOptions({
                  maxChunks: "unbounded",
                  publicationBatchSize: 10,
                });

          const { queryFn } = options;

          if (!Predicate.isFunction(queryFn)) {
            throw new TypeError("Expected a callable stream query function");
          }

          const queryClient = new QueryClient();

          const unsubscribe = queryClient.getQueryCache().subscribe(() => {
            const data = queryClient.getQueryData(options.queryKey);

            if (data === 2 || (Array.isArray(data) && data.length === 2)) {
              controller.abort();
            }
          });

          try {
            const error = yield* Effect.promise(
              async () =>
                await captureFailure(
                  Promise.resolve(
                    queryFn({
                      client: queryClient,
                      queryKey: options.queryKey,
                      signal: controller.signal,
                      meta: undefined,
                    })
                  )
                )
            );

            expect(controller.signal.aborted).toBe(true);
            expect(error).toMatchObject({
              _tag: "EffectRpcQueryError",
              cause: { reasons: [{ _tag: "Die", defect: failure }] },
            });
          } finally {
            unsubscribe();
            queryClient.clear();
          }
        });
      }
    );
  }

  describe.each(finalizerStyles)("client-side %s finalization", (finalizer) => {
    describe.each([
      { operation: "live", ending: "completion", cleanup: "failure" },
      { operation: "streamed", ending: "failure", cleanup: "failure" },
      { operation: "live", ending: "failure", cleanup: "success" },
    ] as const)(
      "after $operation stream $ending and cleanup $cleanup",
      ({ operation, ending, cleanup }) => {
        it("preserves complete stream and finalizer Causes", async () => {
          const group = RpcGroup.make(
            Rpc.make("watch", {
              success: Schema.Int,
              error: Schema.String,
              stream: true,
            })
          );

          const streamCause = Cause.combine(
            Cause.fail("stream failed"),
            Cause.die(new Error("stream defect"))
          );

          const values =
            ending === "completion"
              ? Stream.succeed(1)
              : Stream.succeed(1).pipe(
                  Stream.concat(Stream.failCause(streamCause))
                );

          const release =
            cleanup === "failure"
              ? Effect.failCause(releaseDefects)
              : Effect.void;

          const source = withFinalizer(finalizer, values, release);

          const nativeExit = await Effect.runPromiseExit(
            Stream.runDrain(source)
          );

          if (Exit.isSuccess(nativeExit)) {
            throw new TypeError("Expected a native stream failure");
          }

          const client = fakeFlatClient(group, () => source);

          const rpc = createRpcQueryUtils(group, {
            client,
            keyPrefix: [
              "client-finalization",
              finalizer,
              operation,
              ending,
              cleanup,
            ],
          });

          const queryClient = new QueryClient({
            defaultOptions: { queries: { retry: false } },
          });

          try {
            const error = await captureFailure(
              operation === "live"
                ? queryClient.query(rpc.watch.liveOptions())
                : queryClient.query(
                    rpc.watch.streamedOptions({ maxChunks: "unbounded" })
                  )
            );

            expect(error).toBeInstanceOf(EffectRpcQueryError);
            expect(error).toMatchObject({ rpcTag: "watch", operation });

            if (!isEffectRpcQueryError(error)) {
              throw new TypeError("Expected an RPC execution error");
            }

            expect(Equal.equals(error.cause, nativeExit.cause)).toBe(true);

            const streamFailureReasons =
              cleanup === "success"
                ? streamCause.reasons
                : [
                    Cause.makeDieReason("stream failed"),
                    ...streamCause.reasons.slice(1),
                    ...releaseDefects.reasons,
                  ];

            const expectedReasons =
              ending === "completion"
                ? releaseDefects.reasons
                : streamFailureReasons;

            expect(error.cause.reasons).toStrictEqual(expectedReasons);

            for (const [index, reason] of error.cause.reasons.entries()) {
              const expected = expectedReasons[index];

              if (expected === undefined) {
                throw new TypeError("Unexpected stream failure reason");
              }

              const [actualValue, expectedValue] = [reason, expected].map(
                (value) => {
                  if (Cause.isDieReason(value)) {
                    return value.defect;
                  }

                  return Cause.isFailReason(value) ? value.error : value;
                }
              );

              expect(actualValue).toBe(expectedValue);
            }
          } finally {
            queryClient.clear();
          }
        });
      }
    );

    it.each([
      ["live", 60_000],
      ["streamed", undefined],
      ["streamed", 60_000],
    ] as const)(
      "preserves interruption and cleanup defects when cancelling a pending %s pull with deadline %s",
      async (operation, publicationMaxWaitMs) => {
        const timed = publicationMaxWaitMs !== undefined;
        const cancelOnPublication = timed && operation === "live";

        if (timed) {
          vi.useFakeTimers();
        }

        const releaseGate = Deferred.makeUnsafe<boolean>();
        const entered = Deferred.makeUnsafe<boolean>();
        let interruption: Cause.Cause<never> | undefined;

        const values = Stream.fromEffect(
          Deferred.succeed(entered, true).pipe(
            Effect.andThen(Effect.never),
            Effect.onError((cause) =>
              Effect.sync(() => {
                interruption = cause;
              })
            )
          )
        );

        const release = Deferred.await(releaseGate).pipe(
          Effect.andThen(Effect.failCause(releaseDefects))
        );

        const events = timed
          ? Stream.concat(Stream.make(1, 2), values)
          : values;

        const source = withFinalizer(finalizer, events, release);
        const client = fakeFlatClient(watchGroup, () => source);

        const rpc = createRpcQueryUtils(watchGroup, {
          client,
          keyPrefix: ["pending-pull-cleanup", finalizer, operation],
        });

        const options =
          operation === "live"
            ? rpc.watch.liveOptions({ coalesceMs: publicationMaxWaitMs })
            : rpc.watch.streamedOptions({
                maxChunks: "unbounded",
                publicationBatchSize: 10,
                publicationMaxWaitMs,
              });

        const { queryFn } = options;

        if (!Predicate.isFunction(queryFn)) {
          throw new TypeError("Expected a callable stream query function");
        }

        const queryClient = new QueryClient();
        const controller = new AbortController();

        const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
          if (cancelOnPublication && event.query.state.data === 2) {
            controller.abort();
          }
        });

        let settled = false;

        const pending = (async () => {
          const result = await captureFailure(
            Promise.resolve(
              queryFn({
                client: queryClient,
                queryKey: options.queryKey,
                signal: controller.signal,
                meta: undefined,
              })
            )
          );

          settled = true;

          return result;
        })();

        try {
          await Effect.runPromise(Deferred.await(entered));

          if (!cancelOnPublication) {
            controller.abort();
          }

          if (publicationMaxWaitMs !== undefined) {
            await vi.advanceTimersByTimeAsync(publicationMaxWaitMs);
          }

          const published = { live: 2, streamed: [1] };
          expect({
            aborted: controller.signal.aborted,
            settled,
            data: queryClient.getQueryData(options.queryKey),
          }).toStrictEqual({
            aborted: true,
            settled: false,
            data: timed ? published[operation] : undefined,
          });
          await Effect.runPromise(Deferred.succeed(releaseGate, true));
          const error = await pending;
          expect(error).toMatchObject({
            _tag: "EffectRpcQueryError",
            rpcTag: "watch",
            operation,
          });

          if (!isEffectRpcQueryError(error) || interruption === undefined) {
            throw new TypeError("Expected an interrupted RPC execution error");
          }

          expect(Cause.hasInterruptsOnly(interruption)).toBe(true);
          expect(
            Equal.equals(
              error.cause,
              Cause.combine(interruption, releaseDefects)
            )
          ).toBe(true);
        } finally {
          unsubscribe();
          controller.abort();
          await Effect.runPromise(Deferred.succeed(releaseGate, true));
          await pending;

          if (timed) {
            vi.useRealTimers();
          }

          queryClient.clear();
        }
      }
    );
  });

  it("detaches the abort listener when iterator closure fails", async () => {
    const closeError = new Error("iterator closure failed");
    const controller = new AbortController();

    const source: AsyncIterable<unknown> = {
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          controller.abort();

          return await Promise.resolve({ done: false, value: 1 });
        },
        return: async () => await Promise.reject(closeError),
      }),
    };

    const runPromiseExit = fakeRunner(source);

    const utils = createRpcQueryUtils(watchGroup, {
      client: () => {
        throw new Error("The custom runner must supply the stream iterator");
      },
      keyPrefix: ["app"] as const,
      runtime: runPromiseExit,
    });

    const options = utils.watch.streamedOptions({
      maxChunks: "unbounded",
    });

    const { queryFn } = options;

    if (!Predicate.isFunction(queryFn)) {
      throw new TypeError("Expected a callable stream query function");
    }

    const removeEventListener = vi.spyOn(
      controller.signal,
      "removeEventListener"
    );

    await expect(
      queryFn({
        client: new QueryClient(),
        queryKey: options.queryKey,
        signal: controller.signal,
        meta: undefined,
      })
    ).rejects.toBe(closeError);
    expect(removeEventListener).toHaveBeenCalledWith(
      "abort",
      expect.any(Function)
    );
  });

  it.effect(
    "starts the replacement stream while the cancelled stream finalizer is still pending",
    () =>
      Effect.gen(function* replaceBeforeFinalization() {
        const firstStarted = yield* Deferred.make<boolean>();
        const firstFinalized = yield* Deferred.make<boolean>();
        const firstFinalizerStarted = yield* Deferred.make<boolean>();
        const releaseFirstFinalizer = yield* Deferred.make<boolean>();
        const secondStarted = yield* Deferred.make<boolean>();
        const secondFinalized = yield* Deferred.make<boolean>();
        let run = 0;

        const client = fakeFlatClient(watchGroup, () => {
          run += 1;
          const started = run === 1 ? firstStarted : secondStarted;
          const finalized = run === 1 ? firstFinalized : secondFinalized;
          const isFirst = run === 1;

          return Stream.make(run).pipe(
            Stream.concat(
              Stream.fromEffect(
                Deferred.succeed(started, true).pipe(
                  Effect.andThen(Effect.never)
                )
              )
            ),
            Stream.ensuring(
              Effect.gen(function* finalizeCancelledRun() {
                if (isFirst) {
                  yield* Deferred.succeed(firstFinalizerStarted, true);
                  yield* Deferred.await(releaseFirstFinalizer);
                }

                yield* Deferred.succeed(finalized, true);
              })
            )
          );
        });

        const queryClient = new QueryClient();

        const options = createRpcQueryUtils(watchGroup, {
          client,
          keyPrefix: ["app"] as const,
        }).watch.streamedOptions({ maxChunks: "unbounded" });

        const firstFetch = captureFailure(queryClient.query(options));
        yield* Deferred.await(firstStarted);

        const refetch = captureFailure(
          queryClient.refetchQueries({
            exact: true,
            queryKey: options.queryKey,
          })
        );

        yield* Deferred.await(secondStarted);
        yield* Deferred.await(firstFinalizerStarted);
        const overlapped = !Deferred.isDoneUnsafe(firstFinalized);
        yield* Deferred.succeed(releaseFirstFinalizer, true);
        yield* Deferred.await(firstFinalized);
        yield* Effect.promise(async () => {
          await queryClient
            .cancelQueries({ queryKey: options.queryKey })
            .catch(() => {});
        });
        yield* Deferred.await(secondFinalized);

        yield* Effect.promise(async () => await firstFetch);
        expect(overlapped).toBe(true);
        expect(run).toBe(2);
        yield* Effect.promise(async () => await refetch);
      })
  );

  describe.each(["live", "streamed"] as const)(
    "preserves options and skips execution for the %s object form",
    (operation) => {
      it.effect("preserves options without executing a skipped stream", () =>
        Effect.gen(function* skipStreamExecution() {
          const Watch = Rpc.make("events.watch", {
            payload: { channel: Schema.String },
            success: Schema.String,
            stream: true,
          });

          const streamGroup = RpcGroup.make(Watch);

          const client = yield* makeRpcTestClient(streamGroup, {
            "events.watch": () => Stream.empty,
          });

          const runExit = Effect.runPromiseExitWith(yield* Effect.context());
          let executions = 0;

          const utils = createRpcQueryUtils(streamGroup, {
            client,
            keyPrefix: ["app"] as const,
            runtime: async (effect, options) => {
              executions += 1;

              return await runExit(effect, options);
            },
          });

          const callerOptions = Object.freeze({
            staleTime: 30_000,
            gcTime: 0,
            meta: { source: "conditional" },
          });

          const queryClient = new QueryClient();

          const observer =
            operation === "live"
              ? new QueryObserver(
                  queryClient,
                  utils.events.watch.liveOptions({
                    ...callerOptions,
                    input: skipToken,
                    initialData: "first",
                    select: (value) => value.length,
                  })
                )
              : new QueryObserver(
                  queryClient,
                  utils.events.watch.streamedOptions({
                    maxChunks: "unbounded",
                    ...callerOptions,
                    input: skipToken,
                    refetchMode: "append",
                    initialData: ["first"],
                    select: (values) => values.length,
                  })
                );

          const { options } = observer;
          expect(options).toMatchObject({
            ...callerOptions,
            queryFn: skipToken,
            queryKey: [
              'effect-api-query:v2:["app"]',
              "rpc",
              "events",
              "watch",
              null,
              operation,
            ],
          });
          expect({
            input: "input" in options,
            refetchMode: "refetchMode" in options,
            queryKeyHashFn: "queryKeyHashFn" in options,
          }).toStrictEqual({
            input: false,
            refetchMode: false,
            queryKeyHashFn: false,
          });
          const unsubscribe = observer.subscribe(() => {});
          yield* Effect.promise(async () => {
            await queryClient.invalidateQueries({
              queryKey: utils.events.key(),
            });
          });
          expect(observer.getCurrentResult()).toMatchObject({
            data: operation === "live" ? 5 : 1,
            fetchStatus: "idle",
          });
          expect(executions).toBe(0);
          unsubscribe();
          queryClient.clear();
        })
      );
    }
  );
});
