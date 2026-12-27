import { describe, expect, it } from "@effect/vitest";
import type { QueryKey } from "@tanstack/query-core";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Stream from "effect/Stream";

import { configureUtils } from "#effect-api-query";

import { captureFailure, gate } from "../fixtures/async";
import { makeWatchUtils } from "../fixtures/effect-rpc";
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
