import { describe, expect, it } from "@effect/vitest";
import {
  CancelledError,
  InfiniteQueryObserver,
  MutationObserver,
  QueryClient,
  QueryObserver,
} from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

import {
  configureUtils,
  createRpcQueryUtils,
  EffectRpcQueryError,
  isEffectRpcQueryError,
} from "#effect-api-query";
import type { RunPromiseExit, EffectRpcQueryKeyError } from "#effect-api-query";
import { acquireQueryOwner, prepareInput } from "#effect-api-query/advanced";

import { captureFailure } from "../fixtures/async";
import { group, makeClient, makeRpcTestClient } from "../fixtures/effect-rpc";
import { fakeFlatClient } from "../fixtures/fake-clients";
import { makeQueryClient } from "../fixtures/query-cache";

describe("createRpcQueryUtils execution boundaries", () => {
  it("reports a client result that is not an Effect as an execution failure", async () => {
    const utils = createRpcQueryUtils(group, {
      client: fakeFlatClient(group, () => 42),
    });

    const failure = await captureFailure(utils.health.ping.call());
    expect(isEffectRpcQueryError(failure)).toBe(true);

    if (!isEffectRpcQueryError(failure)) {
      return;
    }

    expect(Cause.squash(failure.cause)).toStrictEqual(
      new TypeError(
        "RPC client returned an unexpected value for tag health.ping"
      )
    );
  });

  it.effect("executes unary leaves with raw success and prepared input", () =>
    Effect.gen(function* executeDirectRpc() {
      const client = yield* makeClient();
      const encodedIds: number[] = [];

      const utils = createRpcQueryUtils(group, {
        client,
        keyEncoders: {
          "users.get": ({ id }) => {
            encodedIds.push(id);

            return id;
          },
        },
      });

      const input = prepareInput(utils.users.get, { id: 7 });

      const configured = configureUtils(utils.users.get, {
        query: { staleTime: 500 },
      });

      const raw = yield* Effect.promise(
        async () => await captureFailure(utils.health.ping.call())
      );

      const expected = { id: 7, locale: "en", name: "Ada" };

      const user = yield* Effect.promise(
        async () => await configured.call({ input })
      );

      const effectValue = yield* configured.effect({ input });
      expect({ raw, user, effectValue, encodedIds }).toStrictEqual({
        encodedIds: [7],
        raw: undefined,
        user: expected,
        effectValue: expected,
      });
      expect(() =>
        createRpcQueryUtils(group, { client }).users.get.effect({ input })
      ).toThrow("Prepared input belongs to another utility leaf");

      const error = yield* Effect.promise(
        async () => await captureFailure(utils.diagnostics.fail.call())
      );

      expect(error).toMatchObject({
        _tag: "EffectRpcQueryError",
        operation: "call",
      });
      expect(yield* Effect.flip(utils.diagnostics.fail.effect())).toBe(
        "declared-failure"
      );
      expect(
        ["call", "effect"].some((key) => Object.hasOwn(utils.events.watch, key))
      ).toBe(false);
    }).pipe(Effect.scoped)
  );

  it("tracks direct calls through the inherited runtime and honors abort signals", async () => {
    const contract = RpcGroup.make(Rpc.make("wait", { success: Schema.Void }));
    const started = Deferred.makeUnsafe<undefined>();
    const finalized = Deferred.makeUnsafe<undefined>();
    let clientCalls = 0;

    const client = {
      wait: () => {
        clientCalls += 1;

        return Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() => Deferred.succeed(finalized, undefined))
        );
      },
    };

    const runtime = {
      runner: Effect.runPromiseExit,
      async runPromiseExit<A, E>(
        this: { readonly runner: RunPromiseExit },
        effect: Effect.Effect<A, E>,
        options?: { readonly signal?: AbortSignal }
      ) {
        return await this.runner(effect, options);
      },
    };

    const utils = createRpcQueryUtils(contract, { client, runtime });

    const owner = await acquireQueryOwner(
      async () => await Promise.resolve(utils)
    );

    const tracked = owner.trackUtils(utils).wait;
    const controller = new AbortController();

    const interrupted = captureFailure(
      tracked.call({ signal: controller.signal })
    );

    await Effect.runPromise(Deferred.await(started));
    controller.abort();
    await expect(interrupted).resolves.toMatchObject({
      operation: "call",
      cause: { reasons: [expect.objectContaining({ _tag: "Interrupt" })] },
    });
    await Effect.runPromise(Deferred.await(finalized));

    const duringRetirement = captureFailure(
      tracked.call({ signal: new AbortController().signal })
    );

    await owner.dispose();
    await expect(duringRetirement).resolves.toMatchObject({
      operation: "call",
    });
    await expect(tracked.call()).rejects.toThrow("Query owner is retired");
    expect(clientCalls).toBe(2);
  });

  it.effect("executes and advances infinite queries through Query Core", () =>
    Effect.gen(function* advanceInfiniteQueries() {
      const ListPage = Rpc.make("pages.list", {
        payload: {
          cursor: Schema.Int,
          pageSize: Schema.Int.pipe(
            Schema.optionalKey,
            Schema.withConstructorDefault(Effect.succeed(2))
          ),
        },
        success: Schema.Struct({
          cursor: Schema.Int,
          nextCursor: Schema.NullOr(Schema.Int),
          values: Schema.Array(Schema.Int),
        }),
      });

      const pagesGroup = RpcGroup.make(ListPage);
      const executedCursors: number[] = [];

      const client = yield* makeRpcTestClient(pagesGroup, {
        "pages.list": Effect.fn("TestRpc.pages.list")(
          ({
            cursor,
            pageSize = 2,
          }: {
            readonly cursor: number;
            readonly pageSize?: number;
          }) =>
            Effect.sync(() => {
              executedCursors.push(cursor);

              return {
                cursor,
                nextCursor: cursor < 2 ? cursor + 1 : null,
                values: Array.from(
                  { length: pageSize },
                  (_, index) => cursor * pageSize + index
                ),
              };
            })
        ),
      });

      const queryClient = new QueryClient();

      const utils = createRpcQueryUtils(pagesGroup, {
        client,
        keyPrefix: ["app"] as const,
      });

      const options = utils.pages.list.infiniteOptions({
        getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
        initialPageParam: 0,
        input: (cursor) => ({ cursor }),
        meta: { source: "infinite-test" },
        staleTime: Number.POSITIVE_INFINITY,
      });

      const first = yield* Effect.promise(
        async () => await queryClient.infiniteQuery(options)
      );

      expect(first).toStrictEqual({
        pageParams: [0],
        pages: [{ cursor: 0, nextCursor: 1, values: [0, 1] }],
      });
      expect({ queryKey: options.queryKey, meta: options.meta }).toStrictEqual({
        queryKey: utils.pages.list.infiniteKey({ input: { cursor: 0 } }),
        meta: { source: "infinite-test" },
      });

      const observer = new InfiniteQueryObserver(queryClient, options);

      const second = yield* Effect.promise(
        async () => await observer.fetchNextPage()
      );

      expect(second.data).toStrictEqual({
        pageParams: [0, 1],
        pages: [
          { cursor: 0, nextCursor: 1, values: [0, 1] },
          { cursor: 1, nextCursor: 2, values: [2, 3] },
        ],
      });
      expect(queryClient.getQueryData(options.queryKey)).toStrictEqual(
        second.data
      );

      yield* Effect.promise(async () => {
        await queryClient.invalidateQueries({
          queryKey: utils.pages.list.infiniteKey({ input: { cursor: 0 } }),
        });
      });
      yield* Effect.promise(async () => {
        await queryClient.refetchQueries({ queryKey: options.queryKey });
      });
      yield* Effect.promise(
        async () => await new QueryClient().infiniteQuery(options)
      );
      expect(executedCursors).toStrictEqual([0, 1, 0, 1, 0]);
    })
  );

  it.effect("preserves a cached null page cursor when refetching", () =>
    Effect.gen(function* refetchNullPageCursor() {
      const pagesGroup = RpcGroup.make(
        Rpc.make("pages.list", {
          payload: { cursor: Schema.NullOr(Schema.Int) },
          success: Schema.Struct({ cursor: Schema.NullOr(Schema.Int) }),
        })
      );

      const executedCursors: (number | null)[] = [];

      const client = yield* makeRpcTestClient(pagesGroup, {
        "pages.list": ({ cursor }) =>
          Effect.sync(() => {
            executedCursors.push(cursor);

            return { cursor };
          }),
      });

      const queryClient = yield* makeQueryClient();

      const utils = createRpcQueryUtils(pagesGroup, {
        client,
        keyPrefix: ["null-cursor"],
      });

      const options = utils.pages.list.infiniteOptions<number | null>({
        initialPageParam: 0,
        input: (cursor) => ({ cursor }),
        getNextPageParam: () => null,
      });

      queryClient.setQueryData(options.queryKey, {
        pages: [{ cursor: null }],
        pageParams: [null],
      });

      const result = yield* Effect.promise(
        async () => await queryClient.infiniteQuery(options)
      );

      expect(result).toStrictEqual({
        pages: [{ cursor: null }],
        pageParams: [null],
      });
      expect(executedCursors).toStrictEqual([null]);
    })
  );

  it.effect(
    "executes mutation variables without invalidating cached queries",
    () =>
      Effect.gen(function* executeMutationWithoutInvalidation() {
        const Read = Rpc.make("counter.read", { success: Schema.Finite });

        const SetCounter = Rpc.make("counter.set", {
          payload: { value: Schema.Finite },
          success: Schema.Finite,
        });

        const counterGroup = RpcGroup.make(Read, SetCounter);
        let value = 0;

        const client = yield* makeRpcTestClient(counterGroup, {
          "counter.read": Effect.fn("TestRpc.counter.read")(() =>
            Effect.sync(() => value)
          ),
          "counter.set": Effect.fn("TestRpc.counter.set")(
            ({ value: nextValue }: { readonly value: number }) =>
              Effect.sync(() => {
                value = nextValue;

                return value;
              })
          ),
        });

        const queryClient = new QueryClient();

        const utils = createRpcQueryUtils(counterGroup, {
          client,
          keyPrefix: ["app"] as const,
        });

        const readOptions = utils.counter.read.queryOptions({
          staleTime: Number.POSITIVE_INFINITY,
        });

        expect(
          yield* Effect.promise(
            async () => await queryClient.query(readOptions)
          )
        ).toBe(0);

        const firstOptions = utils.counter.set.mutationOptions({
          gcTime: 60_000,
        });

        const secondOptions = utils.counter.set.mutationOptions({
          gcTime: 60_000,
        });

        expect({
          fresh: firstOptions !== secondOptions,
          frozen: Object.isFrozen(firstOptions),
          properties: new Set(Object.keys(firstOptions)),
        }).toStrictEqual({
          fresh: true,
          frozen: false,
          properties: new Set(["gcTime", "mutationFn", "mutationKey"]),
        });
        expect({
          key: firstOptions.mutationKey,
          shared: firstOptions.mutationKey === utils.counter.set.mutationKey(),
        }).toStrictEqual({
          key: [
            'effect-api-query:v2:["app"]',
            "rpc",
            "counter",
            "set",
            null,
            "mutation",
          ],
          shared: true,
        });

        const mutation = new MutationObserver(queryClient, firstOptions);

        const mutated = yield* Effect.promise(
          async () => await mutation.mutate({ value: 2 })
        );

        expect({ result: mutated, stored: value }).toStrictEqual({
          result: 2,
          stored: 2,
        });
        expect(
          yield* Effect.promise(
            async () => await queryClient.query(readOptions)
          )
        ).toBe(0);
      })
  );

  it.effect(
    "uses an injected runner for mutation Effects with residual services",
    () =>
      Effect.gen(function* provideMutationEncodingService() {
        class MutationEncodingService extends Context.Service<
          MutationEncodingService,
          { readonly suffix: string }
        >()("effect-api-query/tests/MutationEncodingService") {}

        const Payload = Schema.Struct({ value: Schema.String }).pipe(
          Schema.middlewareEncoding((encoding) =>
            MutationEncodingService.pipe(Effect.flatMap(() => encoding))
          )
        );

        const Update = Rpc.make("encoding.update", {
          payload: Payload,
          success: Schema.String,
        });

        const encodingGroup = RpcGroup.make(Update);

        const client = yield* makeRpcTestClient(encodingGroup, {
          "encoding.update": Effect.fn("TestRpc.encoding.update")(({ value }) =>
            Effect.succeed(value)
          ),
        });

        const runExit = Effect.runPromiseExitWith(yield* Effect.context());
        let runnerUsed = false;

        const runPromiseExit: RunPromiseExit<MutationEncodingService> = async (
          effect,
          options
        ) => {
          runnerUsed = true;

          return await runExit(
            Effect.provideService(effect, MutationEncodingService, {
              suffix: "provided",
            }),
            options
          );
        };

        const utils = createRpcQueryUtils(encodingGroup, {
          client,
          keyEncoders: {
            "encoding.update": (payload) => payload,
          },
          keyPrefix: ["app"] as const,
          runtime: runPromiseExit,
        });

        const mutation = new MutationObserver(
          new QueryClient(),
          utils.encoding.update.mutationOptions()
        );

        expect(
          yield* Effect.promise(
            async () => await mutation.mutate({ value: "updated" })
          )
        ).toBe("updated");
        expect(runnerUsed).toBe(true);
      })
  );

  it.effect(
    "executes with the default runner and reuses query-stable cached data",
    () =>
      Effect.gen(function* reuseQueryStableCacheData() {
        const ReadProfile = Rpc.make("profiles.read", {
          payload: {
            id: Schema.Finite,
            locale: Schema.String.pipe(
              Schema.optionalKey,
              Schema.withConstructorDefault(Effect.succeed("en"))
            ),
          },
          success: Schema.Struct({
            id: Schema.Finite,
            locale: Schema.String,
            source: Schema.String,
          }),
        });

        const profileGroup = RpcGroup.make(ReadProfile);
        let source = "first execution";

        const client = yield* makeRpcTestClient(profileGroup, {
          "profiles.read": Effect.fn("TestRpc.profiles.read")(
            (payload: { readonly id: number; readonly locale?: string }) =>
              Effect.sync(() => {
                const response = {
                  id: payload.id,
                  locale: payload.locale ?? "en",
                  source,
                };

                source = "second execution";

                return response;
              })
          ),
        });

        const queryClient = new QueryClient();

        const utils = createRpcQueryUtils(profileGroup, {
          client,
          keyPrefix: ["app"] as const,
        });

        const firstOptions = utils.profiles.read.queryOptions({
          input: { id: 1 },
          staleTime: Number.POSITIVE_INFINITY,
        });

        const secondOptions = utils.profiles.read.queryOptions({
          input: { id: 1, locale: "en" },
          staleTime: Number.POSITIVE_INFINITY,
        });

        expect(firstOptions.queryKey).toStrictEqual(secondOptions.queryKey);
        expect(firstOptions.queryKey.at(-1)).toStrictEqual({
          id: 1,
          locale: "en",
        });

        const first = yield* Effect.promise(
          async () => await queryClient.query(firstOptions)
        );

        const cached = yield* Effect.promise(
          async () => await queryClient.query(secondOptions)
        );

        expect(first).toStrictEqual({
          id: 1,
          locale: "en",
          source: "first execution",
        });
        expect(cached).toStrictEqual(first);
      })
  );

  it.effect(
    "normalizes only successful undefined query data and sets no Query policy",
    () =>
      Effect.gen(function* normalizeUndefinedSuccess() {
        const client = yield* makeClient();

        const utils = createRpcQueryUtils(group, {
          client,
          keyPrefix: ["app"] as const,
        });

        const options = utils.health.ping.queryOptions();

        expect(new Set(Object.keys(options))).toStrictEqual(
          new Set(["queryFn", "queryKey"])
        );
        expect(
          yield* Effect.promise(
            async () => await new QueryClient().query(options)
          )
        ).toBeNull();
      })
  );

  it.effect(
    "fails synchronous key preparation before Query Core can execute the RPC",
    () =>
      Effect.gen(function* rejectSynchronousKeyPreparation() {
        const Invalid = Rpc.make("invalid.read", {
          payload: { value: Schema.String },
          success: Schema.String,
        });

        const invalidGroup = RpcGroup.make(Invalid);

        const client = yield* makeRpcTestClient(invalidGroup, {
          "invalid.read": Effect.fn("TestRpc.invalid.read")(
            function* rejectPrematureRpcExecution() {
              return yield* Effect.die(
                new Error("RPC executed before key preparation completed")
              );
            }
          ),
        });

        const utils = createRpcQueryUtils(invalidGroup, {
          client,
          keyPrefix: ["app"] as const,
        });

        // oxlint-disable-next-line anti-slop/no-known-value-widening
        const invalidInput: { readonly value: string } = {
          // @ts-expect-error Runtime construction rejects a numeric value.
          value: 42,
        };

        expect(() =>
          utils.invalid.read.queryOptions({ input: invalidInput })
        ).toThrow(
          expect.objectContaining<Partial<EffectRpcQueryKeyError>>({
            code: "PayloadConstructionFailed",
            rpcTag: "invalid.read",
          })
        );
      })
  );

  it.effect(
    "identifies the RPC when a later infinite page payload cannot be constructed",
    () =>
      Effect.gen(function* rejectLaterPagePayload() {
        const Bounded = Rpc.make("pages.bounded", {
          payload: { cursor: Schema.Int.check(Schema.isLessThan(1)) },
          success: Schema.Struct({ cursor: Schema.Int }),
        });

        const boundedGroup = RpcGroup.make(Bounded);

        const client = yield* makeRpcTestClient(boundedGroup, {
          "pages.bounded": Effect.fn("TestRpc.pages.bounded")(
            ({ cursor }: { readonly cursor: number }) =>
              Effect.succeed({ cursor })
          ),
        });

        const utils = createRpcQueryUtils(boundedGroup, { client });

        const observer = new InfiniteQueryObserver(
          new QueryClient(),
          utils.pages.bounded.infiniteOptions({
            getNextPageParam: (lastPage) => lastPage.cursor + 1,
            initialPageParam: 0,
            input: (cursor) => ({ cursor }),
            retry: false,
          })
        );

        yield* Effect.promise(async () => await observer.refetch());

        const next = yield* Effect.promise(
          async () => await observer.fetchNextPage()
        );

        expect(next.error).toMatchObject({
          code: "PayloadConstructionFailed",
          rpcTag: "pages.bounded",
        });
        expect(next.data?.pages).toStrictEqual([{ cursor: 0 }]);
      })
  );

  it.effect("interrupts default Effect execution when Query Core cancels", () =>
    Effect.gen(function* interruptDefaultQuery() {
      const Slow = Rpc.make("diagnostics.slow", { success: Schema.String });
      const slowGroup = RpcGroup.make(Slow);
      const started = yield* Deferred.make<boolean>();
      const interrupted = yield* Deferred.make<boolean>();

      const client = yield* makeRpcTestClient(slowGroup, {
        "diagnostics.slow": Effect.fn("TestRpc.diagnostics.slow")(
          function* waitForQueryCancellation() {
            yield* Deferred.succeed(started, true);

            return yield* Effect.never;
          },
          Effect.onInterrupt(() =>
            Deferred.succeed(interrupted, true).pipe(Effect.asVoid)
          )
        ),
      });

      const queryClient = new QueryClient();

      const utils = createRpcQueryUtils(slowGroup, {
        client,
        keyPrefix: ["app"] as const,
      });

      const query = queryClient.query(utils.diagnostics.slow.queryOptions());
      yield* Deferred.await(started);
      yield* Effect.promise(async () => {
        await queryClient.cancelQueries({
          queryKey: utils.diagnostics.slow.key(),
        });
      });
      yield* Deferred.await(interrupted);
      yield* Effect.promise(async () => {
        await expect(query).rejects.toBeInstanceOf(CancelledError);
      });
    })
  );

  it.effect("interrupts infinite page execution when Query Core cancels", () =>
    Effect.gen(function* interruptInfinitePage() {
      const SlowPage = Rpc.make("diagnostics.slow-page", {
        payload: { cursor: Schema.Int },
        success: Schema.String,
      });

      const slowGroup = RpcGroup.make(SlowPage);
      const started = yield* Deferred.make<boolean>();
      const interrupted = yield* Deferred.make<boolean>();

      const client = yield* makeRpcTestClient(slowGroup, {
        "diagnostics.slow-page": Effect.fn("TestRpc.diagnostics.slow-page")(
          function* waitForInfiniteCancellation() {
            yield* Deferred.succeed(started, true);

            return yield* Effect.never;
          },
          Effect.onInterrupt(() =>
            Deferred.succeed(interrupted, true).pipe(Effect.asVoid)
          )
        ),
      });

      const queryClient = new QueryClient();

      const utils = createRpcQueryUtils(slowGroup, {
        client,
        keyPrefix: ["app"] as const,
      });

      const options = utils.diagnostics["slow-page"].infiniteOptions({
        getNextPageParam: (): undefined => {},
        initialPageParam: 0,
        input: (cursor: number) => ({ cursor }),
      });

      const query = queryClient.infiniteQuery(options);
      yield* Deferred.await(started);
      yield* Effect.promise(async () => {
        await queryClient.cancelQueries({ queryKey: options.queryKey });
      });
      yield* Deferred.await(interrupted);
      yield* Effect.promise(async () => {
        await expect(query).rejects.toBeInstanceOf(CancelledError);
      });
    })
  );

  it.effect("passes user callback errors through untouched", () =>
    Effect.gen(function* propagateSelectFailure() {
      const callbackError = new Error("select failed");
      const client = yield* makeClient();
      const queryClient = new QueryClient();

      const utils = createRpcQueryUtils(group, {
        client,
        keyPrefix: ["app"] as const,
      });

      const observer = new QueryObserver(
        queryClient,
        utils.users.get.queryOptions({
          input: { id: 1 },
          select: () => {
            throw callbackError;
          },
        })
      );

      const observedError = yield* Effect.promise(async () => {
        const result = await observer.refetch();

        return result.error;
      });

      expect(observedError).toBe(callbackError);
    })
  );

  it.effect("wraps failed Exits without changing their Cause", () =>
    Effect.gen(function* preserveFailedQueryCause() {
      const client = yield* makeClient();

      const directExit = yield* Effect.exit(
        client("diagnostics.fail", undefined)
      );

      if (Exit.isSuccess(directExit)) {
        throw new Error("Expected the direct RPC client call to fail");
      }

      const utils = createRpcQueryUtils(group, {
        client,
        keyPrefix: ["app"] as const,
      });

      const error = yield* Effect.promise(
        async () =>
          await captureFailure(
            new QueryClient().query(utils.diagnostics.fail.queryOptions())
          )
      );

      expect(error).toBeInstanceOf(EffectRpcQueryError);
      expect(isEffectRpcQueryError(error)).toBe(true);
      expect(error).toMatchObject({
        _tag: "EffectRpcQueryError",
        operation: "query",
        rpcTag: "diagnostics.fail",
      });

      if (!isEffectRpcQueryError(error)) {
        throw new Error("Expected RPC execution error");
      }

      expect(Equal.equals(error.cause, directExit.cause)).toBe(true);

      for (const unrelated of [
        new Error("other"),
        { _tag: "EffectRpcQueryError" },
      ]) {
        expect(isEffectRpcQueryError(unrelated)).toBe(false);
      }
    })
  );

  it.effect("wraps failed mutation Exits without changing their Cause", () =>
    Effect.gen(function* preserveFailedMutationCause() {
      const client = yield* makeClient();

      const directExit = yield* Effect.exit(
        client("diagnostics.fail", undefined)
      );

      if (Exit.isSuccess(directExit)) {
        throw new Error("Expected the direct RPC client call to fail");
      }

      const queryClient = new QueryClient();

      const utils = createRpcQueryUtils(group, {
        client,
        keyPrefix: ["app"] as const,
      });

      const error = yield* Effect.promise(
        async () =>
          await captureFailure(
            new MutationObserver(
              queryClient,
              utils.diagnostics.fail.mutationOptions()
            ).mutate()
          )
      );

      expect(error).toMatchObject({
        _tag: "EffectRpcQueryError",
        operation: "mutation",
        rpcTag: "diagnostics.fail",
      });

      if (!isEffectRpcQueryError(error)) {
        throw new Error("Expected RPC execution error");
      }

      expect(Equal.equals(error.cause, directExit.cause)).toBe(true);
    })
  );

  it.effect(
    "preserves declared-failure and defect Causes from infinite pages",
    () =>
      Effect.gen(function* preserveInfinitePageCauses() {
        const Declared = Rpc.make("pages.declared", {
          success: Schema.String,
          error: Schema.Literal("declared-failure"),
        });

        const Defect = Rpc.make("pages.defect", { success: Schema.String });
        const failureGroup = RpcGroup.make(Declared, Defect);
        const defect = new Error("page defect");

        const client = yield* makeRpcTestClient(failureGroup, {
          "pages.declared": () => Effect.fail("declared-failure" as const),
          "pages.defect": () => Effect.die(defect),
        });

        const utils = createRpcQueryUtils(failureGroup, {
          client,
          keyPrefix: ["app"] as const,
        });

        const failures = [
          {
            directExit: yield* Effect.exit(client("pages.declared", undefined)),
            query: async () =>
              await captureFailure(
                new QueryClient({
                  defaultOptions: { queries: { retry: false } },
                }).infiniteQuery(
                  utils.pages.declared.infiniteOptions({
                    getNextPageParam: (): undefined => {},
                    initialPageParam: 0,
                  })
                )
              ),
            tag: "pages.declared",
          },
          {
            directExit: yield* Effect.exit(client("pages.defect", undefined)),
            query: async () =>
              await captureFailure(
                new QueryClient({
                  defaultOptions: { queries: { retry: false } },
                }).infiniteQuery(
                  utils.pages.defect.infiniteOptions({
                    getNextPageParam: (): undefined => {},
                    initialPageParam: 0,
                  })
                )
              ),
            tag: "pages.defect",
          },
        ] as const;

        for (const { directExit, query, tag } of failures) {
          if (Exit.isSuccess(directExit)) {
            throw new Error(`Expected ${tag} to fail`);
          }

          const error = yield* Effect.promise(query);

          expect(error).toMatchObject({
            _tag: "EffectRpcQueryError",
            operation: "infinite",
            rpcTag: tag,
          });

          if (!isEffectRpcQueryError(error)) {
            throw new Error("Expected RPC execution error");
          }

          expect(Equal.equals(error.cause, directExit.cause)).toBe(true);
        }
      })
  );

  it.effect("defers mutation payload construction to Effect execution", () =>
    Effect.gen(function* deferMutationPayloadConstruction() {
      const Update = Rpc.make("profiles.update", {
        payload: { name: Schema.String },
        success: Schema.String,
      });

      const updateGroup = RpcGroup.make(Update);

      const client = yield* makeRpcTestClient(updateGroup, {
        "profiles.update": Effect.fn("TestRpc.profiles.update")(({ name }) =>
          Effect.succeed(name)
        ),
      });

      const queryClient = new QueryClient();

      const utils = createRpcQueryUtils(updateGroup, {
        client,
        keyPrefix: ["app"] as const,
      });

      const options = utils.profiles.update.mutationOptions();

      // oxlint-disable-next-line anti-slop/no-known-value-widening
      const invalidVariables: { readonly name: string } = {
        // @ts-expect-error Runtime validation rejects a numeric name.
        name: 42,
      };

      const directExit = yield* Effect.exit(
        client("profiles.update", invalidVariables)
      );

      if (Exit.isSuccess(directExit)) {
        throw new Error("Expected invalid mutation variables to fail");
      }

      const error = yield* Effect.promise(
        async () =>
          await captureFailure(
            new MutationObserver(queryClient, options).mutate(invalidVariables)
          )
      );

      expect(error).toBeInstanceOf(EffectRpcQueryError);
      expect(error).toMatchObject({
        operation: "mutation",
        rpcTag: "profiles.update",
      });

      if (!isEffectRpcQueryError(error)) {
        throw new Error("Expected RPC execution error");
      }

      expect(Equal.equals(error.cause, directExit.cause)).toBe(true);
    })
  );

  it.effect("does not retain raw query input in execution errors", () =>
    Effect.gen(function* omitRawQueryInput() {
      const FailSecret = Rpc.make("secrets.fail", {
        payload: { secret: Schema.String },
        success: Schema.String,
        error: Schema.Literal("declared-failure"),
      });

      const secretGroup = RpcGroup.make(FailSecret);

      const client = yield* makeRpcTestClient(secretGroup, {
        "secrets.fail": Effect.fn("TestRpc.secrets.fail")(
          function* failSecretRpc() {
            return yield* Effect.fail("declared-failure" as const);
          }
        ),
      });

      const utils = createRpcQueryUtils(secretGroup, {
        client,
        keyPrefix: ["app"] as const,
      });

      const error = yield* Effect.promise(
        async () =>
          await captureFailure(
            new QueryClient().query(
              utils.secrets.fail.queryOptions({
                input: { secret: "do-not-retain" },
              })
            )
          )
      );

      expect(error).toBeInstanceOf(EffectRpcQueryError);
      expect(error).not.toHaveProperty("input");
      expect(error).not.toHaveProperty("payload");

      if (!(error instanceof Error)) {
        throw new TypeError("Expected an execution error");
      }

      expect(error.message).not.toContain("do-not-retain");
      expect(JSON.stringify(error)).not.toContain("do-not-retain");
    })
  );

  it.effect("passes runner rejections through untouched", () =>
    Effect.gen(function* propagateRunnerRejection() {
      const rejection = new Error("runner rejected");

      const runPromiseExit: RunPromiseExit = async () =>
        await Promise.reject(rejection);

      const client = yield* makeClient();

      const utils = createRpcQueryUtils(group, {
        client,
        keyPrefix: ["app"] as const,
        runtime: runPromiseExit,
      });

      yield* Effect.promise(async () => {
        await expect(
          new QueryClient().query(utils.health.ping.queryOptions())
        ).rejects.toBe(rejection);
      });

      yield* Effect.promise(async () => {
        await expect(
          new MutationObserver(
            new QueryClient(),
            utils.health.ping.mutationOptions()
          ).mutate()
        ).rejects.toBe(rejection);
      });
    })
  );

  it.effect("passes mutation callback errors through untouched", () =>
    Effect.gen(function* propagateMutationCallbackFailure() {
      const callbackError = new Error("onMutate failed");
      const runExit = Effect.runPromiseExitWith(yield* Effect.context());
      let executed = false;

      const runPromiseExit: RunPromiseExit = async (effect, options) => {
        executed = true;

        return await runExit(effect, options);
      };

      const client = yield* makeClient();

      const utils = createRpcQueryUtils(group, {
        client,
        keyPrefix: ["app"] as const,
        runtime: runPromiseExit,
      });

      const mutation = new MutationObserver(
        new QueryClient(),
        utils.users.get.mutationOptions({
          onMutate: () => {
            throw callbackError;
          },
        })
      );

      yield* Effect.promise(async () => {
        await expect(mutation.mutate({ id: 1 })).rejects.toBe(callbackError);
      });
      expect(executed).toBe(false);
    })
  );

  it.effect("forwards query abort signals and gives mutations no signal", () =>
    Effect.gen(function* forwardQueryAbortSignal() {
      let querySignal: AbortSignal | undefined;
      let mutationReceivedOptions: boolean | undefined;
      const context = yield* Effect.context();
      const runPromise = Effect.runPromiseWith(context);
      const runExit = Effect.runPromiseExitWith(context);

      const runPromiseExit: RunPromiseExit = async (effect, options) => {
        if (options?.signal === undefined) {
          mutationReceivedOptions = options !== undefined;
        } else {
          const { signal } = options;
          querySignal = signal;
          await runPromise(
            Effect.callback((resume) => {
              const onAbort = () => {
                resume(Effect.void);
              };

              signal.addEventListener("abort", onAbort, { once: true });

              if (signal.aborted) {
                onAbort();
              }

              return Effect.sync(() => {
                signal.removeEventListener("abort", onAbort);
              });
            })
          );
        }

        return await runExit(effect, options);
      };

      const client = yield* makeClient();
      const queryClient = new QueryClient();

      const utils = createRpcQueryUtils(group, {
        client,
        keyPrefix: ["app"] as const,
        runtime: runPromiseExit,
      });

      const query = queryClient.query(utils.health.ping.queryOptions());
      yield* Effect.yieldNow;
      yield* Effect.promise(async () => {
        await queryClient.cancelQueries({ queryKey: utils.health.ping.key() });
      });
      yield* Effect.promise(async () => await query.catch(() => {}));

      expect(querySignal?.aborted).toBe(true);

      const mutation = new MutationObserver(
        queryClient,
        utils.health.ping.mutationOptions()
      );

      yield* Effect.promise(async () => {
        await expect(mutation.mutate()).resolves.toBeUndefined();
      });
      expect(mutationReceivedOptions).toBe(false);
    })
  );
});
