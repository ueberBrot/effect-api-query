import * as NodeSocket from "@effect/platform-node/NodeSocket";
import { expect, it } from "@effect/vitest";
import { CancelledError, QueryClient } from "@tanstack/query-core";
import type { QueryKey } from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";

import { createRpcQueryUtils, isEffectRpcQueryError } from "#effect-api-query";

import { readSocketSnapshot } from "../fixtures/docs-websocket-use.ts";
import { waitForQueryState } from "../fixtures/query-cache.ts";
import { acquireSocketQueries } from "../fixtures/socket-client.ts";
import { serveSocketGroup } from "../fixtures/websocket-server.ts";

interface RetiringSocketOwner {
  queryClient: QueryClient | undefined;
}

const wait = <A>(deferred: Deferred.Deferred<A>) =>
  Deferred.await(deferred).pipe(Effect.timeout("5 seconds"));

const waitForData = (
  queryClient: QueryClient,
  queryKey: QueryKey,
  expected: number | readonly number[]
) =>
  waitForQueryState(
    queryClient,
    () =>
      JSON.stringify(queryClient.getQueryData(queryKey)) ===
      JSON.stringify(expected)
  );

const settle = async (promise: PromiseLike<unknown>) => {
  try {
    return { status: "success", data: await promise } as const;
  } catch (error) {
    return { status: "failure", error } as const;
  }
};

const describeRpcFailure = (
  settled: Awaited<ReturnType<typeof settle>>,
  native: Exit.Exit<unknown, unknown>
) => {
  if (settled.status === "success" || !isEffectRpcQueryError(settled.error)) {
    return settled;
  }

  const { rpcTag, operation, cause } = settled.error;

  return {
    rpcTag,
    operation,
    dies: Cause.hasDies(cause),
    interruptsOnly: Cause.hasInterruptsOnly(cause),
    nativeCause: Exit.isFailure(native) && Equal.equals(native.cause, cause),
  };
};

it.live(
  "unblocks other socket calls when a full one-element stream buffer is cancelled",
  () =>
    Effect.gen(function* checkSocketBufferCancellation() {
      const streamClosed = yield* Deferred.make<boolean>();

      const url = yield* serveSocketGroup({
        "values.read": ({ id }) => Effect.succeed(id * 10),
        "values.watch": () =>
          Stream.range(1, 64).pipe(
            Stream.concat(Stream.fromEffect(Effect.never)),
            Stream.ensuring(
              Deferred.succeed(streamClosed, true).pipe(Effect.asVoid)
            )
          ),
      });

      const { client, queryClient, rpc, dispose } = yield* acquireSocketQueries(
        url,
        "overflow"
      );

      const streamScope = yield* Scope.fork(yield* Effect.scope, "sequential");

      const queue = yield* client(
        "values.watch",
        { channel: "paused" },
        { asQueue: true, streamBufferSize: 1 }
      ).pipe(Scope.provide(streamScope));

      yield* Effect.gen(function* waitForSocketBuffer() {
        while (!(yield* Queue.isFull(queue))) {
          yield* Effect.yieldNow;
        }
      }).pipe(Effect.timeout("5 seconds"));

      const read = queryClient.query(
        rpc.values.read.queryOptions({ input: { id: 3 } })
      );

      yield* Scope.close(streamScope, Exit.void);
      yield* wait(streamClosed);

      const unaffectedRead = yield* Effect.promise(async () => await read).pipe(
        Effect.timeout("5 seconds")
      );

      expect(unaffectedRead).toBe(30);
      yield* dispose;
    }).pipe(Effect.provide(NodeSocket.layerWebSocketConstructor))
);

it.live(
  "keeps stream Schema decoding failures local to their request on a shared socket",
  () =>
    Effect.gen(function* checkSocketDecodeIsolation() {
      const readStarted = yield* Deferred.make<boolean>();
      const releaseRead = yield* Deferred.make<boolean>();
      const streamsClosed = yield* Deferred.make<boolean>();
      let closed = 0;

      const url = yield* serveSocketGroup({
        "values.read": Effect.fnUntraced(function* readAfterDecodeFailure({
          id,
        }) {
          yield* Deferred.succeed(readStarted, true);
          yield* Deferred.await(releaseRead);

          return id * 10;
        }),
        "values.watch": () =>
          Stream.succeed(-1).pipe(
            Stream.concat(Stream.fromEffect(Effect.never)),
            Stream.ensuring(
              Effect.suspend(() => {
                closed += 1;

                return closed === 2
                  ? Deferred.succeed(streamsClosed, true)
                  : Effect.void;
              })
            )
          ),
      });

      const strictGroup = RpcGroup.make(
        Rpc.make("values.read", {
          payload: { id: Schema.Int },
          success: Schema.Int,
        }),
        Rpc.make("values.watch", {
          payload: { channel: Schema.String },
          success: Schema.Int.check(Schema.isGreaterThan(0)),
          stream: true,
        })
      );

      const clientScope = yield* Scope.fork(yield* Effect.scope, "sequential");

      const protocol = yield* Layer.buildWithScope(
        RpcClient.layerProtocolSocket().pipe(
          Layer.provide(RpcSerialization.layerJson),
          Layer.provide(Socket.layerWebSocket(url))
        ),
        clientScope
      );

      const client = yield* RpcClient.make(strictGroup, { flatten: true }).pipe(
        Effect.provide(protocol),
        Scope.provide(clientScope)
      );

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });

      yield* Scope.addFinalizer(
        clientScope,
        Effect.promise(async () => {
          await queryClient.cancelQueries();
          queryClient.clear();
        })
      );

      const rpc = createRpcQueryUtils(strictGroup, {
        client,
        keyPrefix: ["socket", "decode"],
      });

      const readOptions = rpc.values.read.queryOptions({ input: { id: 3 } });
      const read = settle(queryClient.query(readOptions));
      yield* wait(readStarted);
      const rejections = [];

      for (const view of ["streamed", "live"] as const) {
        const result = yield* Effect.promise(async () =>
          view === "streamed"
            ? await settle(
                queryClient.query(
                  rpc.values.watch.streamedOptions({
                    maxChunks: "unbounded",
                    input: { channel: view },
                  })
                )
              )
            : await settle(
                queryClient.query(
                  rpc.values.watch.liveOptions({ input: { channel: view } })
                )
              )
        );

        rejections.push({
          failure: describeRpcFailure(result, Exit.void),
          readFetchStatus: queryClient.getQueryState(readOptions.queryKey)
            ?.fetchStatus,
        });
      }

      expect(rejections).toStrictEqual(
        (["streamed", "live"] as const).map((operation) => ({
          failure: {
            rpcTag: "values.watch",
            operation,
            dies: true,
            interruptsOnly: false,
            nativeCause: false,
          },
          readFetchStatus: "fetching",
        }))
      );
      yield* wait(streamsClosed);
      yield* Deferred.succeed(releaseRead, true);
      expect(yield* Effect.promise(async () => await read)).toStrictEqual({
        status: "success",
        data: 30,
      });
      yield* Scope.close(clientScope, Exit.void);
      expect(closed).toBe(2);
    }).pipe(Effect.provide(NodeSocket.layerWebSocketConstructor))
);

it.live(
  "runs concurrent reads and both open stream views through a ready WebSocket client",
  () =>
    Effect.gen(function* checkSocketConcurrency() {
      const readsStarted = yield* Deferred.make<boolean>();
      const releaseReads = yield* Deferred.make<boolean>();
      const releaseSecond = yield* Deferred.make<boolean>();
      const historyClosed = yield* Deferred.make<boolean>();
      const liveClosed = yield* Deferred.make<boolean>();
      let started = 0;

      const url = yield* serveSocketGroup({
        "values.read": Effect.fnUntraced(function* readConcurrentRequests({
          id,
        }) {
          started += 1;

          if (started === 2) {
            yield* Deferred.succeed(readsStarted, true);
          }

          yield* Deferred.await(releaseReads);

          return id * 10;
        }),
        "values.watch": ({ channel }) =>
          Stream.succeed(1).pipe(
            Stream.concat(
              channel === "clock"
                ? Stream.empty
                : Stream.fromEffect(
                    Deferred.await(releaseSecond).pipe(Effect.as(2))
                  )
            ),
            Stream.concat(Stream.fromEffect(Effect.never)),
            Stream.ensuring(
              Deferred.succeed(
                channel === "history" ? historyClosed : liveClosed,
                true
              ).pipe(Effect.asVoid)
            )
          ),
      });

      const { queryClient, rpc, dispose } = yield* acquireSocketQueries(
        url,
        "first"
      );

      const reads = [1, 2].map(
        async (id) =>
          await queryClient.query(
            rpc.values.read.queryOptions({ input: { id } })
          )
      );

      const historyOptions = rpc.values.watch.streamedOptions({
        maxChunks: "unbounded",
        input: { channel: "history" },
        rpcOptions: { streamBufferSize: 16 },
      });

      const liveOptions = rpc.values.watch.liveOptions({
        input: { channel: "live" },
        rpcOptions: { streamBufferSize: 16 },
      });

      const history = settle(queryClient.query(historyOptions));
      const live = settle(queryClient.query(liveOptions));
      yield* wait(readsStarted);
      yield* waitForData(queryClient, historyOptions.queryKey, [1]);
      yield* waitForData(queryClient, liveOptions.queryKey, 1);

      const observe = Effect.fnUntraced(function* observe(queryKey: QueryKey) {
        const state = queryClient.getQueryState(queryKey);

        return {
          status: state?.status,
          fetchStatus: state?.fetchStatus,
          historyClosed: yield* Deferred.isDone(historyClosed),
          liveClosed: yield* Deferred.isDone(liveClosed),
        };
      });

      const open = {
        status: "success",
        fetchStatus: "fetching",
        historyClosed: false,
        liveClosed: false,
      };

      expect([
        yield* observe(historyOptions.queryKey),
        yield* observe(liveOptions.queryKey),
      ]).toStrictEqual([open, open]);
      yield* Effect.promise(async () => {
        await queryClient.cancelQueries({
          queryKey: historyOptions.queryKey,
          exact: true,
        });
      });
      yield* wait(historyClosed);
      expect({
        history: yield* Effect.promise(async () => await history),
        live: yield* observe(liveOptions.queryKey),
      }).toStrictEqual({
        history: { status: "success", data: [1] },
        live: { ...open, historyClosed: true },
      });
      yield* Deferred.succeed(releaseSecond, true);
      yield* waitForData(queryClient, liveOptions.queryKey, 2);
      yield* Deferred.succeed(releaseReads, true);

      const values = yield* Effect.promise(
        async () => await Promise.all(reads)
      );

      yield* Effect.promise(async () => {
        await queryClient.cancelQueries({
          queryKey: liveOptions.queryKey,
          exact: true,
        });
      });
      yield* wait(liveClosed);
      expect({
        reads: values,
        live: yield* Effect.promise(async () => await live),
        snapshot: yield* readSocketSnapshot(url),
      }).toStrictEqual({
        reads: [10, 20],
        live: { status: "success", data: 2 },
        snapshot: { reads: [10, 20], history: [1], latest: 1 },
      });
      yield* dispose;
      expect({
        fetching: queryClient.isFetching(),
        cached: queryClient.getQueryCache().getAll().length,
      }).toStrictEqual({ fetching: 0, cached: 0 });
    }).pipe(Effect.provide(NodeSocket.layerWebSocketConstructor)),
  20_000
);

it.live(
  "retires one socket owner before disposal and acquires an independent replacement",
  () =>
    Effect.gen(function* checkSocketReplacement() {
      const oldClosed = yield* Deferred.make<boolean>();
      const unrelatedClosed = yield* Deferred.make<boolean>();
      const replacementClosed = yield* Deferred.make<boolean>();
      const releaseSecond = yield* Deferred.make<boolean>();
      const readStarted = yield* Deferred.make<boolean>();

      const disconnected = yield* Deferred.make<{
        readonly fetching: number | undefined;
        readonly cached: number | undefined;
      }>();

      const ownerFinalizers = [oldClosed, replacementClosed];

      const url = yield* serveSocketGroup({
        "values.read": () =>
          Deferred.succeed(readStarted, true).pipe(
            Effect.andThen(Effect.never)
          ),
        "values.watch": ({ channel }) => {
          const finalized =
            channel === "owner-a" ? ownerFinalizers.shift() : unrelatedClosed;

          if (finalized === undefined) {
            return Stream.die(new Error("Unexpected owner acquisition"));
          }

          return Stream.succeed(1).pipe(
            Stream.concat(
              Stream.fromEffect(
                Deferred.await(releaseSecond).pipe(Effect.as(2))
              )
            ),
            Stream.concat(Stream.fromEffect(Effect.never)),
            Stream.ensuring(
              Deferred.succeed(finalized, true).pipe(Effect.asVoid)
            )
          );
        },
      });

      const retiringOwner: RetiringSocketOwner = { queryClient: undefined };

      const oldOwner = yield* acquireSocketQueries(url, "a").pipe(
        Effect.provideService(RpcClient.ConnectionHooks, {
          onConnect: Effect.void,
          onDisconnect: Effect.suspend(() =>
            Deferred.succeed(disconnected, {
              fetching: retiringOwner.queryClient?.isFetching(),
              cached: retiringOwner.queryClient?.getQueryCache().getAll()
                .length,
            })
          ),
        })
      );

      retiringOwner.queryClient = oldOwner.queryClient;
      const unrelatedOwner = yield* acquireSocketQueries(url, "b");

      const oldOptions = oldOwner.rpc.values.watch.liveOptions({
        input: { channel: "owner-a" },
      });

      const unrelatedOptions = unrelatedOwner.rpc.values.watch.liveOptions({
        input: { channel: "owner-b" },
      });

      const oldRead = settle(
        oldOwner.queryClient.query(
          oldOwner.rpc.values.read.queryOptions({ input: { id: 1 } })
        )
      );

      const oldStream = settle(oldOwner.queryClient.query(oldOptions));

      const unrelatedStream = settle(
        unrelatedOwner.queryClient.query(unrelatedOptions)
      );

      yield* wait(readStarted);
      yield* waitForData(oldOwner.queryClient, oldOptions.queryKey, 1);
      yield* waitForData(
        unrelatedOwner.queryClient,
        unrelatedOptions.queryKey,
        1
      );
      yield* oldOwner.dispose;
      expect(yield* wait(disconnected)).toStrictEqual({
        fetching: 0,
        cached: 0,
      });
      yield* wait(oldClosed);
      const cancelledRead = yield* Effect.promise(async () => await oldRead);
      yield* Effect.promise(async () => await oldStream);
      expect({
        readCancelled:
          cancelledRead.status === "failure" &&
          cancelledRead.error instanceof CancelledError,
        unrelatedClosed: yield* Deferred.isDone(unrelatedClosed),
        unrelatedFetchStatus: unrelatedOwner.queryClient.getQueryState(
          unrelatedOptions.queryKey
        )?.fetchStatus,
      }).toStrictEqual({
        readCancelled: true,
        unrelatedClosed: false,
        unrelatedFetchStatus: "fetching",
      });
      const replacement = yield* acquireSocketQueries(url, "a");

      const replacementOptions = replacement.rpc.values.watch.liveOptions({
        input: { channel: "owner-a" },
      });

      expect(replacementOptions.queryKey).toStrictEqual(oldOptions.queryKey);
      expect(replacement.queryClient).not.toBe(oldOwner.queryClient);

      const replacementStream = settle(
        replacement.queryClient.query(replacementOptions)
      );

      yield* waitForData(
        replacement.queryClient,
        replacementOptions.queryKey,
        1
      );
      yield* Deferred.succeed(releaseSecond, true);
      yield* waitForData(
        unrelatedOwner.queryClient,
        unrelatedOptions.queryKey,
        2
      );
      yield* waitForData(
        replacement.queryClient,
        replacementOptions.queryKey,
        2
      );
      expect(oldOwner.queryClient.getQueryCache().getAll()).toHaveLength(0);
      yield* unrelatedOwner.dispose;
      yield* replacement.dispose;
      yield* wait(unrelatedClosed);
      yield* wait(replacementClosed);
      yield* Effect.promise(
        async () => await Promise.all([unrelatedStream, replacementStream])
      );
    }).pipe(Effect.provide(NodeSocket.layerWebSocketConstructor))
);

it.live(
  "preserves independently interrupted wire Causes while other socket calls continue",
  () =>
    Effect.gen(function* checkSocketInterruption() {
      const readStarted = yield* Deferred.make<boolean>();
      const releaseRead = yield* Deferred.make<boolean>();

      const url = yield* serveSocketGroup({
        "values.read": Effect.fnUntraced(function* readBeforeInterruption({
          id,
        }) {
          if (id < 0) {
            return yield* Effect.failCause(Cause.interrupt(42));
          }

          yield* Deferred.succeed(readStarted, true);
          yield* Deferred.await(releaseRead);

          return id * 10;
        }),
        "values.watch": ({ channel }) => {
          const interruption = Stream.failCause(Cause.interrupt(42));

          return channel.endsWith("emitted")
            ? Stream.succeed(7).pipe(Stream.concat(interruption))
            : interruption;
        },
      });

      const { client, rpc, queryClient, dispose } = yield* acquireSocketQueries(
        url,
        "interrupted"
      );

      const unaffected = queryClient.query(
        rpc.values.read.queryOptions({ input: { id: 3 } })
      );

      yield* wait(readStarted);

      const nativeUnary = yield* client("values.read", { id: -1 }).pipe(
        Effect.exit
      );

      const generatedUnary = yield* Effect.promise(
        async () =>
          await settle(
            queryClient.query(
              rpc.values.read.queryOptions({ input: { id: -1 } })
            )
          )
      );

      const interrupted = {
        dies: false,
        interruptsOnly: true,
        nativeCause: true,
      };

      expect(describeRpcFailure(generatedUnary, nativeUnary)).toStrictEqual({
        rpcTag: "values.read",
        operation: "query",
        ...interrupted,
      });
      const streams = [];
      const expectedStreams = [];

      for (const view of ["streamed", "live"] as const) {
        for (const emitted of [false, true]) {
          const input = { channel: `${view}-${emitted ? "emitted" : "empty"}` };

          const nativeStream = yield* client("values.watch", input, {
            streamBufferSize: 16,
          }).pipe(Stream.runCollect, Effect.exit);

          const options =
            view === "streamed"
              ? rpc.values.watch.streamedOptions({
                  maxChunks: "unbounded",
                  input,
                  rpcOptions: { streamBufferSize: 16 },
                })
              : rpc.values.watch.liveOptions({
                  input,
                  rpcOptions: { streamBufferSize: 16 },
                });

          const generatedStream = yield* Effect.promise(
            async () =>
              await settle(
                view === "streamed"
                  ? queryClient.query(
                      rpc.values.watch.streamedOptions({
                        maxChunks: "unbounded",
                        input,
                        rpcOptions: { streamBufferSize: 16 },
                      })
                    )
                  : queryClient.query(
                      rpc.values.watch.liveOptions({
                        input,
                        rpcOptions: { streamBufferSize: 16 },
                      })
                    )
              )
          );

          const state = queryClient.getQueryState(options.queryKey);
          streams.push({
            failure: describeRpcFailure(generatedStream, nativeStream),
            cachedError:
              generatedStream.status === "failure" &&
              state?.error === generatedStream.error,
            status: state?.status,
            data: state?.data,
            readFetchStatus: queryClient.getQueryState(
              rpc.values.read.queryKey({ input: { id: 3 } })
            )?.fetchStatus,
          });
          const emittedData = view === "streamed" ? [7] : 7;
          expectedStreams.push({
            failure: {
              rpcTag: "values.watch",
              operation: view,
              ...interrupted,
            },
            cachedError: true,
            status: "error",
            data: emitted ? emittedData : undefined,
            readFetchStatus: "fetching",
          });
        }
      }

      expect(streams).toStrictEqual(expectedStreams);
      yield* Deferred.succeed(releaseRead, true);

      const unaffectedRead = yield* Effect.promise(
        async () => await unaffected
      );

      expect(unaffectedRead).toBe(30);
      yield* dispose;
    }).pipe(Effect.provide(NodeSocket.layerWebSocketConstructor))
);
