import { setImmediate } from "node:timers/promises";

import { describe, expect, it } from "@effect/vitest";
import {
  MutationObserver,
  QueryClient,
  QueryObserver,
} from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  configureUtils,
  createRpcQueryUtils,
  skipToken,
} from "#effect-api-query";

import { gate } from "../fixtures/async";
import { makeRpcTestClient, makeWatchUtils } from "../fixtures/effect-rpc";
import { makeQueryClient, waitForQueryState } from "../fixtures/query-cache";

it.effect(
  "runs query interceptors for native retry attempts without changing keys or skipToken",
  () =>
    Effect.gen(function* interceptsRetryAttempts() {
      const group = RpcGroup.make(
        Rpc.make("read", {
          payload: { id: Schema.Int },
          success: Schema.Int,
          error: Schema.Literal("busy"),
        })
      );

      let attempts = 0;

      const client = yield* makeRpcTestClient(group, {
        read: ({ id }) =>
          Effect.suspend(() => {
            attempts += 1;

            return attempts === 1
              ? Effect.fail("busy" as const)
              : Effect.succeed(id);
          }),
      });

      const rpc = createRpcQueryUtils(group, {
        client,
        keyPrefix: ["interceptors"],
      });

      const events: string[] = [];

      const read = configureUtils(rpc.read, {
        query: {
          interceptors: [
            async ({ context, next }) => {
              events.push(context.signal.aborted ? "aborted" : "start");

              try {
                return await next();
              } finally {
                events.push("finish");
              }
            },
          ],
        },
      }).queryOptions;

      const skipped = read({ input: skipToken });
      expect(skipped.queryFn).toBe(skipToken);
      const options = read({ input: { id: 42 }, retry: 1, retryDelay: 0 });
      expect(options.queryKey).toStrictEqual(
        rpc.read.queryKey({ input: { id: 42 } })
      );
      const queryClient = new QueryClient();
      expect(
        yield* Effect.promise(async () => await queryClient.query(options))
      ).toBe(42);
      expect(events).toStrictEqual(["start", "finish", "start", "finish"]);
      queryClient.clear();
    })
);

it.effect(
  "composes awaited shared mutation callbacks before local optimistic callbacks",
  () =>
    Effect.gen(function* composesMutationCallbacks() {
      const group = RpcGroup.make(
        Rpc.make("read", { success: Schema.Int }),
        Rpc.make("write", {
          payload: { value: Schema.Int },
          success: Schema.Int,
        })
      );

      let value = 1;

      const client = yield* makeRpcTestClient(group, {
        read: () => Effect.sync(() => value),
        write: ({ value: nextValue }) =>
          Effect.sync(() => {
            value = nextValue;

            return value;
          }),
      });

      const rpc = createRpcQueryUtils(group, {
        client,
        keyPrefix: ["interceptors"],
      });

      const queryClient = new QueryClient();
      const events: string[] = [];
      yield* Effect.promise(
        async () =>
          await queryClient.query(
            rpc.read.queryOptions({ staleTime: Infinity })
          )
      );

      const write = configureUtils(rpc.write, {
        mutation: {
          onSuccess: async (_data, _input, _optimistic, context) => {
            await context.client.invalidateQueries({
              queryKey: rpc.read.key(),
            });
            events.push("shared success");
          },
          onSettled: () => events.push("shared settled"),
          callbacks: "compose",
        },
      }).mutationOptions;

      const observer = new MutationObserver(
        queryClient,
        write({
          onMutate: ({ value: next }) => ({ previous: next - 1 }),
          onSuccess: (_data, _input, optimistic) =>
            events.push(`local ${optimistic.previous}`),
          onSettled: () => events.push("local settled"),
        })
      );

      expect(
        yield* Effect.promise(async () => await observer.mutate({ value: 2 }))
      ).toBe(2);
      expect(events).toStrictEqual([
        "shared success",
        "local 1",
        "shared settled",
        "local settled",
      ]);
      expect(
        yield* Effect.promise(
          async () =>
            await queryClient.query(
              rpc.read.queryOptions({ staleTime: Infinity })
            )
        )
      ).toBe(2);
      queryClient.clear();
    })
);

it.effect(
  "keeps mutation interceptors active with local callbacks and optional native context",
  () =>
    Effect.gen(function* interceptsMutationContexts() {
      const group = RpcGroup.make(
        Rpc.make("write", {
          payload: { value: Schema.Int },
          success: Schema.Int,
        })
      );

      let writes = 0;

      const client = yield* makeRpcTestClient(group, {
        write: ({ value }) =>
          Effect.sync(() => {
            writes += 1;

            return value;
          }),
      });

      const rpc = createRpcQueryUtils(group, {
        client,
        keyPrefix: ["interceptors"],
      });

      const events: string[] = [];
      const contexts: boolean[] = [];

      const write = configureUtils(rpc.write, {
        mutation: {
          interceptors: [
            async ({ input, context, next: execute }) => {
              const value = await execute();
              contexts.push(context !== undefined);
              context?.client.setQueryData(["written"], input.value);
              events.push("interceptor");

              return value;
            },
          ],
        },
      }).mutationOptions;

      const queryClient = new QueryClient();

      const observer = new MutationObserver(
        queryClient,
        write({ onSuccess: () => events.push("local success") })
      );

      expect(
        yield* Effect.promise(async () => await observer.mutate({ value: 7 }))
      ).toBe(7);
      expect(queryClient.getQueryData(["written"])).toBe(7);
      expect(events).toStrictEqual(["interceptor", "local success"]);
      expect(
        yield* Effect.promise(
          async () => await write().mutationFn({ value: 9 })
        )
      ).toBe(9);
      expect({ contexts, writes }).toStrictEqual({
        contexts: [true, false],
        writes: 2,
      });
      queryClient.clear();
    })
);

it.effect("rejects duplicate execution within one mutation attempt", () =>
  Effect.gen(function* rejectsDuplicateMutationExecution() {
    const group = RpcGroup.make(Rpc.make("write", { success: Schema.Int }));
    let writes = 0;

    const client = yield* makeRpcTestClient(group, {
      write: () =>
        Effect.sync(() => {
          writes += 1;

          return writes;
        }),
    });

    const rpc = createRpcQueryUtils(group, {
      client,
      keyPrefix: ["duplicate-interceptor"],
    });

    const duplicate = configureUtils(rpc.write, {
      mutation: {
        interceptors: [
          async ({ next: execute }) => {
            await execute();

            return await execute();
          },
        ],
      },
    }).mutationOptions;

    const queryClient = yield* makeQueryClient();
    const mutation = new MutationObserver(queryClient, duplicate());
    yield* Effect.promise(async () => {
      await expect(mutation.mutate()).rejects.toThrow("only once per attempt");
    });
    expect(writes).toBe(1);
  })
);

const streamViews = [{ view: "live" }, { view: "streamed" }] as const;

const settle = Effect.promise(async () => {
  await setImmediate();
});

describe.each(streamViews)("a $view interceptor that waits", ({ view }) => {
  const setup = Effect.fnUntraced(function* setupGatedStream(
    source: Stream.Stream<number>,
    gatedAttempt: number
  ) {
    const entered = gate();
    const released = gate();
    let attempts = 0;
    let opened = 0;

    const { watch } = yield* makeWatchUtils(
      () =>
        Stream.suspend(() => {
          opened += 1;

          return source;
        }),
      ["gated-interceptor", view]
    );

    const waitForToken = async <Data>({
      next,
    }: {
      readonly next: () => Promise<Data>;
    }) => {
      attempts += 1;

      if (attempts === gatedAttempt) {
        entered.open();
        await released.promise;
      }

      return await next();
    };

    const configured = configureUtils(watch, {
      live: { interceptors: [waitForToken] },
      streamed: { interceptors: [waitForToken] },
    });

    const queryClient = yield* makeQueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const subscribe = () =>
      view === "live"
        ? new QueryObserver(queryClient, configured.liveOptions()).subscribe(
            () => {}
          )
        : new QueryObserver(
            queryClient,
            configured.streamedOptions({ maxChunks: 10 })
          ).subscribe(() => {});

    return { entered, released, queryClient, subscribe, opened: () => opened };
  });

  it.effect("does not open the stream after the last observer left", () =>
    Effect.gen(function* cancelsWhileInterceptorWaits() {
      const { entered, released, queryClient, subscribe, opened } =
        yield* setup(Stream.concat(Stream.make(1), Stream.never), 1);

      const unsubscribe = subscribe();
      yield* Effect.promise(async () => {
        await entered.promise;
      });
      unsubscribe();
      released.open();
      yield* settle;
      expect({
        opened: opened(),
        fetching: queryClient.isFetching(),
      }).toStrictEqual({ opened: 0, fetching: 0 });
    })
  );

  it.effect("keeps newer data when a cancelled attempt resumes", () =>
    Effect.gen(function* ignoresCancelledAttempt() {
      const { entered, released, queryClient, subscribe } = yield* setup(
        Stream.make(1, 2, 3),
        2
      );

      const unsubscribe = subscribe();

      const isIdle = () => queryClient.isFetching() === 0;
      yield* waitForQueryState(queryClient, isIdle);
      void queryClient.invalidateQueries();
      yield* Effect.promise(async () => {
        await entered.promise;
      });
      void queryClient.invalidateQueries();
      yield* waitForQueryState(queryClient, isIdle);
      released.open();
      yield* settle;

      const [query] = queryClient.getQueryCache().getAll();
      expect(query?.state).toMatchObject({
        data: view === "live" ? 3 : [1, 2, 3],
        status: "success",
        fetchStatus: "idle",
      });
      unsubscribe();
    })
  );
});
