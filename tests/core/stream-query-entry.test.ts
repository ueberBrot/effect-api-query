import { describe, expect, it } from "@effect/vitest";
import type { QueryKey } from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Stream from "effect/Stream";

import {
  configureUtils,
  createRpcQueryUtils,
  getExecutionCause,
} from "#effect-api-query";

import { captureFailure, gate } from "../fixtures/async";
import { makeWatchUtils, watchGroup } from "../fixtures/effect-rpc";
import { fakeFlatClient } from "../fixtures/fake-clients";
import { makeQueryClient } from "../fixtures/query-cache";

describe("the cache entry of a stream fetch", () => {
  describe.each([
    {
      name: "throws",
      hash: (): string => {
        throw new TypeError("Foreign keys require an id");
      },
    },
    { name: "collides", hash: () => "constant" },
  ])("next to a query whose hash function $name", ({ hash }) => {
    it.effect("ignores that hash function", () =>
      Effect.gen(function* ignoreForeignHash() {
        const { watch } = yield* makeWatchUtils(
          () => Stream.make(1, 2),
          ["foreign-hash"]
        );

        const queryClient = yield* makeQueryClient({
          defaultOptions: { queries: { retry: false } },
        });

        const foreign = queryClient.getQueryCache().build(queryClient, {
          queryKey: ["foreign"],
          queryHash: "constant",
          queryKeyHashFn: hash,
        });

        const data = yield* Effect.promise(
          async () =>
            await queryClient.query(
              watch.streamedOptions({ maxChunks: "unbounded" })
            )
        );

        expect(data).toStrictEqual([1, 2]);
        expect(foreign.state.dataUpdateCount).toBe(0);
      })
    );
  });

  it.effect(
    "uses the new entry after a hashing change and rejects a refetch of the old one",
    () =>
      Effect.gen(function* changeHashing() {
        let executions = 0;

        const { watch } = yield* makeWatchUtils(() => {
          executions += 1;

          return Stream.succeed(executions);
        }, ["hash-change"]);

        const queryClient = yield* makeQueryClient({
          defaultOptions: { queries: { retry: false } },
        });

        const cache = queryClient.getQueryCache();
        const options = watch.streamedOptions({ maxChunks: "unbounded" });

        const fetch = Effect.promise(
          async () => await queryClient.query(options)
        );

        yield* fetch;
        const [old] = cache.getAll();

        if (old === undefined) {
          throw new TypeError("Expected a cached stream");
        }

        queryClient.setDefaultOptions({
          queries: {
            retry: false,
            queryKeyHashFn: (key: QueryKey) => `new:${JSON.stringify(key)}`,
          },
        });

        const refetchOld = Effect.promise(
          async () => await captureFailure(old.fetch())
        );

        const unsupported = {
          _tag: "EffectRpcQueryConfigError",
          rpcTag: "watch",
          code: "UnsupportedQueryHash",
        };

        expect(yield* refetchOld).toMatchObject(unsupported);
        expect(cache.getAll()).toStrictEqual([old]);
        expect(yield* fetch).toStrictEqual([2]);
        expect(yield* refetchOld).toMatchObject(unsupported);
        expect({
          old: old.state.data,
          current: queryClient.getQueryData(options.queryKey),
          executions,
        }).toStrictEqual({ old: [1], current: [2], executions: 2 });
      })
  );

  describe.each([
    { name: "the same options object", reuse: true },
    { name: "equal options", reuse: false },
  ])("when a hashing change gives $name a second entry", ({ reuse }) => {
    it.effect("rejects a refetch of the old entry beside a new fetch", () =>
      Effect.gen(function* overlapEntries() {
        const release = yield* Deferred.make<boolean>();
        const started = yield* Deferred.make<boolean>();
        let executions = 0;

        const { watch } = yield* makeWatchUtils(() => {
          executions += 1;

          return executions === 1
            ? Stream.succeed(1)
            : Stream.fromEffect(
                Deferred.succeed(started, true).pipe(
                  Effect.andThen(Deferred.await(release)),
                  Effect.as(executions)
                )
              );
        }, ["overlapping-entries"]);

        const queryClient = yield* makeQueryClient({
          defaultOptions: { queries: { retry: false } },
        });

        const makeOptions = () =>
          watch.streamedOptions({ maxChunks: "unbounded" });

        const options = makeOptions();
        yield* Effect.promise(async () => await queryClient.query(options));
        const [old] = queryClient.getQueryCache().getAll();

        queryClient.setDefaultOptions({
          queries: {
            retry: false,
            queryKeyHashFn: (key: QueryKey) => `new:${JSON.stringify(key)}`,
          },
        });

        const current = queryClient.query(reuse ? options : makeOptions());
        yield* Deferred.await(started);

        expect(
          yield* Effect.promise(
            async () => await captureFailure(Promise.resolve(old?.fetch()))
          )
        ).toMatchObject({ code: "UnsupportedQueryHash" });
        yield* Deferred.succeed(release, true);
        expect(yield* Effect.promise(async () => await current)).toStrictEqual([
          2,
        ]);
        expect(old?.state.data).toStrictEqual([1]);
      })
    );
  });

  it.effect("never mixes two running entries that share a key object", () =>
    Effect.gen(function* restoreHashing() {
      const release = yield* Deferred.make<boolean>();
      const started = yield* Deferred.make<boolean>();
      let executions = 0;

      const { watch } = yield* makeWatchUtils(() => {
        executions += 1;

        return executions === 3
          ? Stream.fromEffect(
              Deferred.succeed(started, true).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.as(3)
              )
            )
          : Stream.succeed(executions);
      }, ["restored-hashing"]);

      const queryClient = yield* makeQueryClient();
      const cache = queryClient.getQueryCache();
      const options = watch.streamedOptions({ maxChunks: "unbounded" });

      const useHash = (name: string) => {
        queryClient.setDefaultOptions({
          queries: {
            queryKeyHashFn: (key: QueryKey) => name + JSON.stringify(key),
          },
        });
      };

      const fetch = Effect.promise(
        async () => await queryClient.query(options)
      );

      useHash("first:");
      yield* fetch;
      useHash("second:");
      yield* fetch;
      const [first, second] = cache.getAll();

      const running = captureFailure(Promise.resolve(second?.fetch()));
      yield* Deferred.await(started);
      useHash("first:");

      expect(
        yield* Effect.promise(
          async () => await captureFailure(Promise.resolve(first?.fetch()))
        )
      ).toMatchObject({ code: "UnsupportedQueryHash" });
      yield* Deferred.succeed(release, true);
      expect(yield* Effect.promise(async () => await running)).toMatchObject({
        code: "UnsupportedQueryHash",
      });
      expect([first?.state.data, second?.state.data]).toStrictEqual([
        [1],
        undefined,
      ]);
    })
  );

  it.effect("keeps a running stream in its entry after a hashing change", () =>
    Effect.gen(function* changeHashingDuringStream() {
      const release = yield* Deferred.make<boolean>();
      const published = yield* Deferred.make<boolean>();
      let executions = 0;

      const { watch } = yield* makeWatchUtils(() => {
        executions += 1;

        return executions === 1
          ? Stream.succeed(1).pipe(
              Stream.concat(
                Stream.fromEffect(Effect.as(Deferred.await(release), 3))
              )
            )
          : Stream.succeed(2);
      }, ["hash-change-during-stream"]);

      const queryClient = yield* makeQueryClient();
      const cache = queryClient.getQueryCache();

      const fetch = async () =>
        await queryClient.query(
          watch.streamedOptions({ maxChunks: "unbounded" })
        );

      cache.subscribe(({ query }) => {
        if (query.state.dataUpdateCount === 1) {
          Deferred.doneUnsafe(published, Exit.succeed(true));
        }
      });

      const first = fetch();
      yield* Deferred.await(published);
      queryClient.setDefaultOptions({
        queries: {
          queryKeyHashFn: (key: QueryKey) => `new:${JSON.stringify(key)}`,
        },
      });
      expect(yield* Effect.promise(fetch)).toStrictEqual([2]);
      yield* Deferred.succeed(release, true);
      expect(
        yield* Effect.promise(async () => await captureFailure(first))
      ).toMatchObject({ code: "UnsupportedQueryHash" });
      expect(cache.getAll().map(({ state }) => state.data)).toStrictEqual([
        [1],
        [2],
      ]);
    })
  );

  it.effect("retries after other code overwrites the fetch status", () =>
    Effect.gen(function* overwriteStatus() {
      let executions = 0;

      const { watch } = yield* makeWatchUtils(() => {
        executions += 1;

        return executions === 1 ? Stream.die("dropped") : Stream.succeed(2);
      }, ["overwritten-status"]);

      const queryClient = yield* makeQueryClient();

      const data = yield* Effect.promise(
        async () =>
          await queryClient.query({
            ...watch.liveOptions(),
            retry: () => {
              const [query] = queryClient.getQueryCache().getAll();
              query?.setState({ fetchStatus: "idle" });

              return true;
            },
            retryDelay: 0,
          })
      );

      expect(data).toBe(2);
    })
  );

  it.effect("ends a source without pauses when an observer cancels", () =>
    Effect.gen(function* cancelSynchronousSource() {
      let pulled = 0;

      const { watch } = createRpcQueryUtils(watchGroup, {
        client: fakeFlatClient(watchGroup, () =>
          Stream.range(1, 1000).pipe(
            Stream.rechunk(1),
            Stream.tap((value) =>
              Effect.sync(() => {
                pulled = value;
              })
            )
          )
        ),
      });

      const queryClient = yield* makeQueryClient();

      queryClient.getQueryCache().subscribe(({ query }) => {
        if (query.state.data === 3) {
          void queryClient.cancelQueries();
        }
      });
      yield* Effect.promise(
        async () => await captureFailure(queryClient.query(watch.liveOptions()))
      );
      expect(pulled).toBe(3);
    })
  );

  it.effect("reports a failed write together with a failed cleanup", () =>
    Effect.gen(function* failWriteAndCleanup() {
      const { watch } = createRpcQueryUtils(watchGroup, {
        client: fakeFlatClient(watchGroup, () =>
          Stream.make(1, 2).pipe(Stream.ensuring(Effect.die("cleanup")))
        ),
      });

      const queryClient = yield* makeQueryClient();

      const error = yield* Effect.promise(
        async () =>
          await captureFailure(
            queryClient.query({
              ...watch.streamedOptions({ maxChunks: "unbounded" }),
              retry: false,
              structuralSharing: () => {
                throw new Error("cannot share");
              },
            })
          )
      );

      const cause = getExecutionCause(error);

      expect(cause && Cause.pretty(cause)).toMatch(
        /cannot share[\s\S]*cleanup/u
      );
    })
  );

  it.effect(
    "stays with the newer fetch when a cancelled attempt leaves its interceptor",
    () =>
      Effect.gen(function* cancelInInterceptor() {
        const entered = yield* Deferred.make<boolean>();
        const release = gate();
        const late = yield* Deferred.make<unknown>();
        let attempt = 0;

        const { watch } = configureUtils(
          yield* makeWatchUtils(() => Stream.succeed(attempt), ["late-reset"]),
          {
            streamed: {
              maxChunks: "unbounded",
              interceptors: [
                async ({ next }) => {
                  attempt += 1;

                  if (attempt !== 2) {
                    return await next();
                  }

                  Deferred.doneUnsafe(entered, Exit.succeed(true));
                  await release.promise;

                  try {
                    return await next();
                  } catch (error) {
                    Deferred.doneUnsafe(late, Exit.succeed(error));
                    throw error;
                  }
                },
              ],
            },
          }
        );

        const queryClient = yield* makeQueryClient({
          defaultOptions: { queries: { retry: false } },
        });

        const options = watch.streamedOptions();

        const fetch = async () =>
          await captureFailure(queryClient.query(options));

        yield* Effect.promise(fetch);
        const second = fetch();
        yield* Deferred.await(entered);
        yield* Effect.promise(async () => {
          await queryClient.cancelQueries();
          await second;
        });
        expect(yield* Effect.promise(fetch)).toStrictEqual([3]);

        release.open();
        expect(yield* Deferred.await(late)).toMatchObject({
          name: "AbortError",
        });
        expect(queryClient.getQueryState(options.queryKey)).toMatchObject({
          data: [3],
          fetchStatus: "idle",
          status: "success",
        });
      })
  );

  it.effect("does not open the stream when the reset triggers a cancel", () =>
    Effect.gen(function* cancelOnReset() {
      let opened = 0;

      const { watch } = yield* makeWatchUtils(
        () =>
          Stream.sync(() => {
            opened += 1;

            return opened;
          }),
        ["cancel-on-reset"]
      );

      const queryClient = yield* makeQueryClient();
      const options = watch.streamedOptions({ maxChunks: "unbounded" });
      yield* Effect.promise(async () => await queryClient.query(options));

      const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
        if (event.type === "updated" && event.query.state.data === undefined) {
          void queryClient.cancelQueries();
        }
      });

      yield* Effect.promise(
        async () => await captureFailure(queryClient.query(options))
      );
      unsubscribe();

      expect({
        opened,
        data: queryClient.getQueryData(options.queryKey),
      }).toStrictEqual({ opened: 1, data: [1] });
    })
  );

  it.effect(
    "stops the stream and keeps the error when structuralSharing throws",
    () =>
      Effect.gen(function* failStructuralSharing() {
        const finalized = yield* Deferred.make<boolean>();
        const failure = new Error("cannot share");

        const { watch } = yield* makeWatchUtils(
          () =>
            Stream.make(1, 2).pipe(
              Stream.concat(Stream.never),
              Stream.ensuring(Deferred.succeed(finalized, true))
            ),
          ["failed-write"]
        );

        const queryClient = yield* makeQueryClient();

        const error = yield* Effect.promise(
          async () =>
            await captureFailure(
              queryClient.query({
                ...watch.streamedOptions({
                  maxChunks: "unbounded",
                  publicationBatchSize: 10,
                  publicationMaxWaitMs: 1,
                }),
                retry: false,
                structuralSharing: (previous) => {
                  if (previous === undefined) {
                    return [1];
                  }

                  throw failure;
                },
              })
            )
        );

        yield* Deferred.await(finalized);
        expect(error).toBe(failure);
      })
  );
});
