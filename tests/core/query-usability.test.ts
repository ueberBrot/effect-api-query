import { describe, expect, it } from "@effect/vitest";
import {
  InfiniteQueryObserver,
  QueryClient,
  skipToken,
} from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as Option from "effect/Option";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  configureUtils,
  createRpcQueryUtils,
  createHttpApiQueryUtils,
  EffectHttpApiQueryError,
  EffectRpcQueryError,
  findDeclaredError,
  getDeclaredError,
  getExecutionCause,
  isEffectApiQueryError,
  matchDeclaredError,
  retryExecutionError,
} from "#effect-api-query";
import { consumeEvents, prepareInput } from "#effect-api-query/advanced";

import { makeRpcTestClient } from "../fixtures/effect-rpc";
import { makeStubHttpClient } from "../fixtures/http-client";
import { makeQueryClient } from "../fixtures/query-cache";

const group = RpcGroup.make(
  Rpc.make("users.read", { payload: { id: Schema.Int }, success: Schema.Int }),
  Rpc.make("users.nested.read", {
    payload: { id: Schema.Int },
    success: Schema.Int,
  }),
  Rpc.make("users.watch", {
    payload: { id: Schema.Int },
    success: Schema.Int,
    stream: true,
  })
);

const handlers = group.of({
  "users.read": ({ id }) => Effect.succeed(id),
  "users.nested.read": ({ id }) => Effect.succeed(id),
  "users.watch": ({ id }) => Stream.make(id),
});

describe("query usability", () => {
  it.effect(
    "keeps constructor-sensitive operations behind a query-stable RPC",
    () =>
      Effect.gen(function* constructorOwnership() {
        class Advancing extends Schema.Class<
          Advancing,
          { readonly brand: unique symbol }
        >("Advancing")({
          id: Schema.Int,
        }) {
          static override make(input: { readonly id: number }): Advancing {
            return super.make({ id: input.id + 1 });
          }
        }

        const contract = RpcGroup.make(
          Rpc.make("sensitive", { payload: Advancing, success: Schema.Int }),
          Rpc.make("stable", {
            payload: {
              id: Schema.Int,
              locale: Schema.String.pipe(
                Schema.withConstructorDefault(Effect.succeed("en"))
              ),
            },
            success: Schema.String,
          })
        );

        const client = yield* makeRpcTestClient(contract, {
          sensitive: ({ id }) => Effect.succeed(id),
          stable: ({ id, locale }) => Effect.succeed(`${id}:${locale}`),
        });

        const rpc = createRpcQueryUtils(contract, {
          client,
          keyPrefix: ["construction"],
        });

        const queryClient = yield* makeQueryClient();
        const unsafe = rpc.sensitive.queryOptions({ input: { id: 1 } });
        expect({
          key: unsafe.queryKey.at(-1),
          result: yield* Effect.promise(
            async () => await queryClient.query(unsafe)
          ),
        }).toStrictEqual({ key: { id: 2 }, result: 3 });

        const mutation = queryClient
          .getMutationCache()
          .build(queryClient, rpc.sensitive.mutationOptions());

        expect(
          yield* Effect.promise(async () => await mutation.execute({ id: 1 }))
        ).toBe(2);
        const input = prepareInput(rpc.stable, { id: 2 });

        const configured = configureUtils(rpc.stable, {
          query: { staleTime: 1000 },
        });

        const options = configured.queryOptions({ input });
        expect(options.queryKey).toStrictEqual(
          rpc.stable.queryKey({ input: { id: 2, locale: "en" } })
        );

        const preparedResult = yield* Effect.promise(
          async () => await queryClient.query(options)
        );

        const ordinaryResult = yield* Effect.promise(
          async () =>
            await queryClient.query(
              rpc.stable.queryOptions({
                input: { id: 2, locale: "en" },
                staleTime: 0,
              })
            )
        );

        expect([preparedResult, ordinaryResult]).toStrictEqual([
          "2:en",
          "2:en",
        ]);
        expect(() => prepareInput(rpc.stable, { id: 1.5 })).toThrow(
          expect.objectContaining({ code: "PayloadConstructionFailed" })
        );
      })
  );
  it.effect("reuses preparation across views and rejects another owner", () =>
    Effect.gen(function* reusesPreparation() {
      const client = yield* makeRpcTestClient(group, handlers);
      let encoded = 0;

      const make = () =>
        createRpcQueryUtils(group, {
          client,
          keyPrefix: ["prepared"],
          keyEncoders: {
            "users.read": (input) => {
              encoded += 1;

              return input;
            },
          },
        });

      const rpc = make();
      const input = prepareInput(rpc.users.read, { id: 7 });
      const options = rpc.users.read.queryOptions({ input });
      expect({
        encoded,
        key: rpc.users.read.queryKey({ input }),
        infinite: rpc.users.read.infiniteKey({ input }),
      }).toStrictEqual({
        encoded: 1,
        key: options.queryKey,
        infinite: [
          'effect-api-query:v2:["prepared"]',
          "rpc",
          "users",
          "read",
          null,
          "infinite",
          { id: 7 },
        ],
      });
      const queryClient = new QueryClient();

      try {
        expect(
          yield* Effect.promise(async () => await queryClient.query(options))
        ).toBe(7);
        expect(() => make().users.read.queryOptions({ input })).toThrow(
          "another utility leaf"
        );
        expect(() => rpc.users.nested.read.queryKey({ input })).toThrow(
          "another utility leaf"
        );

        const configured = configureUtils(rpc.users.read, {
          query: { staleTime: 100 },
        });

        const again = prepareInput(configured, { id: 8 });
        expect(
          yield* Effect.promise(
            async () =>
              await queryClient.query(configured.queryOptions({ input: again }))
          )
        ).toBe(8);
        const watch = prepareInput(rpc.users.watch, { id: 9 });
        expect(
          yield* Effect.promise(
            async () =>
              await queryClient.query(
                rpc.users.watch.streamedOptions({
                  maxChunks: "unbounded",
                  input: watch,
                })
              )
          )
        ).toStrictEqual([9]);
      } finally {
        queryClient.clear();
      }
    })
  );
  it.effect("rejects prepared tokens returned by infinite page inputs", () =>
    Effect.gen(function* rejectsInfiniteTokens() {
      const client = yield* makeRpcTestClient(group, handlers);
      const rpc = createRpcQueryUtils(group, { client });
      const token = prepareInput(rpc.users.read, { id: 7 });

      const pages = {
        initialPageParam: 0,
        getNextPageParam: (_last: number, all: readonly number[]) =>
          all.length < 2 ? all.length : undefined,
      };

      expect(() =>
        rpc.users.read.infiniteOptions({
          ...pages,
          // @ts-expect-error Infinite page inputs return input values, not prepared tokens.
          input: () => token,
        })
      ).toThrow("Infinite query input must return input values");
      const queryClient = new QueryClient();

      try {
        const options = rpc.users.read.infiniteOptions({
          ...pages,
          // @ts-expect-error Infinite page inputs return input values, not prepared tokens.
          input: (page: number) => (page === 0 ? { id: 1 } : token),
        });

        yield* Effect.promise(
          async () => await queryClient.infiniteQuery(options)
        );
        const observer = new InfiniteQueryObserver(queryClient, options);

        const next = yield* Effect.promise(
          async () => await observer.fetchNextPage()
        );

        expect(next.error).toStrictEqual(
          new TypeError(
            "Infinite query input must return input values, not prepared tokens"
          )
        );
      } finally {
        queryClient.clear();
      }
    })
  );
  it.effect(
    "configures query and mutation views together with ordered interception",
    () =>
      Effect.gen(function* configuresViews() {
        const client = yield* makeRpcTestClient(group, handlers);

        const rpc = createRpcQueryUtils(group, {
          client,
          keyPrefix: ["composition"],
        });

        const calls: string[] = [];

        const leaf = configureUtils(rpc.users.read, {
          query: {
            staleTime: 1000,
            interceptors: [
              async ({ next: execute }) => {
                calls.push("outer");
                const value = await execute();
                calls.push("outer done");

                return value;
              },
              async ({ next }) => {
                calls.push("inner");

                return await next();
              },
            ],
          },
          mutation: {
            onSuccess: () => {
              calls.push("shared success");
            },
            callbacks: "compose",
            interceptors: [
              async ({ next }) => {
                calls.push("mutation");

                return await next();
              },
            ],
          },
        });

        const options = leaf.queryOptions({
          input: { id: 1 },
          staleTime: 2000,
        });

        const queryClient = yield* makeQueryClient();
        expect(options.staleTime).toBe(2000);
        expect(leaf.queryOptions({ input: skipToken }).queryFn).toBe(skipToken);
        expect(
          yield* Effect.promise(async () => await queryClient.query(options))
        ).toBe(1);

        const mutation = queryClient.getMutationCache().build(
          queryClient,
          leaf.mutationOptions({
            onSuccess: () => {
              calls.push("local success");
            },
          })
        );

        expect(
          yield* Effect.promise(async () => await mutation.execute({ id: 2 }))
        ).toBe(2);
        expect(calls).toStrictEqual([
          "outer",
          "inner",
          "outer done",
          "mutation",
          "shared success",
          "local success",
        ]);
      })
  );
  it.effect("filters prepared stream input across retention policies", () =>
    Effect.gen(function* filterPreparedStream() {
      const client = yield* makeRpcTestClient(group, handlers);
      const rpc = createRpcQueryUtils(group, { client });
      const leaf = rpc.users.watch;
      const queryClient = yield* makeQueryClient();
      const input = prepareInput(leaf, { id: 1 });
      queryClient.setQueryData(leaf.streamedKey({ input, maxChunks: 2 }), [1]);
      queryClient.setQueryData(leaf.streamedKey({ input, maxChunks: 5 }), [1]);
      queryClient.setQueryData(
        leaf.streamedKey({ input: { id: 2 }, maxChunks: 2 }),
        [2]
      );
      queryClient.setQueryData(leaf.liveKey({ input }), 1);

      const filter = leaf.queryFilter({
        view: "streamed",
        input,
      });

      queryClient.removeQueries(filter);
      expect(queryClient.getQueriesData(leaf.queryFilter())).toHaveLength(2);
      expect(
        queryClient.getQueriesData(leaf.queryFilter({ view: "streamed" }))
      ).toHaveLength(1);
    })
  );
  it.effect(
    "filters a branch view across nested leaves and composes native predicates",
    () =>
      Effect.gen(function* filtersViews() {
        const client = yield* makeRpcTestClient(group, handlers);

        const rpc = createRpcQueryUtils(group, {
          client,
          keyPrefix: [{ tenant: "one" }],
        });

        const queryClient = yield* makeQueryClient();
        queryClient.setQueryData(
          rpc.users.read.queryKey({ input: { id: 1 } }),
          1
        );
        queryClient.setQueryData(
          rpc.users.nested.read.queryKey({ input: { id: 2 } }),
          2
        );
        queryClient.setQueryData(
          rpc.users.read.infiniteKey({ input: { id: 1 } }),
          {
            pages: [1],
            pageParams: [0],
          }
        );
        queryClient.setQueryData(
          rpc.users.watch.liveKey({ input: { id: 1 } }),
          1
        );
        const filter = rpc.users.queryFilter({ view: "query" });
        yield* Effect.promise(async () => {
          await queryClient.invalidateQueries(filter);
        });
        expect(
          queryClient
            .getQueryCache()
            .findAll({ predicate: (query) => query.state.isInvalidated })
        ).toHaveLength(2);
        expect(
          queryClient.getQueriesData(
            rpc.users.queryFilter({
              view: "query",
              predicate: (query) => query.state.data === 2,
            })
          )
        ).toHaveLength(1);
        expect(
          queryClient.getQueriesData(rpc.queryFilter({ view: "metadata" }))
        ).toHaveLength(0);
      })
  );
});

const fallback = () => "fallback";

describe("typed failures", () => {
  const missing = { _tag: "NotFound", id: 1 } as const;
  const busy = { _tag: "Busy", seconds: 10 } as const;

  type Failure = typeof missing | typeof busy;

  const httpIdentity = {
    apiId: "test",
    groupId: "users",
    endpoint: "get",
    method: "GET",
  };

  const adapters = [
    (cause: Cause.Cause<Failure>) =>
      new EffectRpcQueryError("users.get", "query", cause),
    (cause: Cause.Cause<Failure>) =>
      new EffectHttpApiQueryError(httpIdentity, "query", cause),
  ] as const;

  it.each(adapters)(
    "classifies one declared failure across adapters (%#)",
    (wrap) => {
      const cause = Cause.fail(missing);
      const error = wrap(cause);
      const cases = { NotFound: (failure: typeof missing) => failure.id };

      const retry = retryExecutionError({
        shouldRetry: (failure, count) => failure === missing && count < 5,
      });

      expect({
        recognized: isEffectApiQueryError(error),
        original: getExecutionCause(error) === cause,
      }).toStrictEqual({ recognized: true, original: true });
      expect(matchDeclaredError(error, cases, fallback)).toBe(1);
      expect(matchDeclaredError(wrap(Cause.fail(busy)), cases, fallback)).toBe(
        "fallback"
      );
      expect([0, 1, 2, 3, 4].map((count) => retry(count, error))).toStrictEqual(
        [true, true, true, false, false]
      );

      const custom = retryExecutionError({
        shouldRetry: () => true,
        maxRetries: 1,
      });

      expect([custom(0, error), custom(1, error)]).toStrictEqual([true, false]);
    }
  );

  it.each(adapters)("falls back for other Cause shapes (%#)", (wrap) => {
    const retry = retryExecutionError({
      shouldRetry: () => {
        throw new Error("Expected to bypass the retry callback");
      },
    });

    const causes = [
      Cause.empty,
      Cause.die(missing),
      Cause.interrupt(1),
      Cause.combine(Cause.fail(missing), Cause.fail(busy)),
      Cause.combine(Cause.fail(missing), Cause.die("defect")),
    ];

    for (const cause of causes) {
      const error = wrap(cause);
      expect(getExecutionCause(error)).toBe(cause);
      expect(
        matchDeclaredError(error, { NotFound: () => 1 }, (original) => original)
      ).toBe(error);
      expect(retry(0, error)).toBe(false);
    }

    const error = new Error("runner failed", { cause: Cause.fail(missing) });
    expect(isEffectApiQueryError(error)).toBe(false);
    expect(getExecutionCause(error)).toBeUndefined();
    expect(matchDeclaredError(error, {}, (original) => original)).toBe(error);
    expect(retry(0, error)).toBe(false);
  });

  it("matches typed failures without hiding compound causes or defects", () => {
    const failure = { _tag: "NotFound", id: 1 } as const;
    const error = new EffectRpcQueryError("read", "query", Cause.fail(failure));
    expect(findDeclaredError(error, "NotFound")).toStrictEqual(
      Option.some(failure)
    );

    const defect = new EffectRpcQueryError<typeof failure>(
      "read",
      "query",
      Cause.die(failure)
    );

    expect(findDeclaredError(defect, "NotFound")).toStrictEqual(Option.none());

    const compound = new EffectRpcQueryError(
      "read",
      "query",
      Cause.combine(Cause.fail(failure), Cause.die("defect"))
    );

    expect(findDeclaredError(compound, "NotFound")).toStrictEqual(
      Option.none()
    );
  });

  it("returns the single typed failure as a plain value", () => {
    const failure = { _tag: "NotFound", id: 1 } as const;
    const error = new EffectRpcQueryError("read", "query", Cause.fail(failure));
    expect(getDeclaredError(error)).toBe(failure);
    expect([null, new Error("other")].map(getDeclaredError)).toStrictEqual([
      undefined,
      undefined,
    ]);

    for (const cause of [
      Cause.die(failure),
      Cause.interrupt(1),
      Cause.combine(Cause.fail(failure), Cause.fail({ ...failure, id: 2 })),
    ]) {
      expect(
        getDeclaredError(new EffectRpcQueryError("read", "query", cause))
      ).toBeUndefined();
    }
  });
});

it.effect(
  "consumes sequentially, awaits cleanup, and preserves handler failure",
  () =>
    Effect.gen(function* consumesEvents() {
      const events: string[] = [];

      const source = Stream.make(1, 2, 3).pipe(
        Stream.ensuring(
          Effect.sync(() => {
            events.push("cleanup");
          })
        )
      );

      const exit = yield* Effect.exit(
        consumeEvents(source, {
          onStart: Effect.sync(() => {
            events.push("start");
          }),
          onEvent: (value) =>
            Effect.gen(function* onEvent() {
              events.push(String(value));

              if (value === 2) {
                return yield* Effect.fail("handler failed");
              }

              return yield* Effect.void;
            }),
          onExit: () =>
            Effect.sync(() => {
              events.push("exit");
            }),
        })
      );

      expect(exit).toStrictEqual(Exit.fail("handler failed"));
      expect(events).toStrictEqual(["start", "1", "2", "cleanup", "exit"]);
    })
);

it.effect("reuses HTTP preparation for buffered and metadata views", () =>
  Effect.gen(function* preparesHttp() {
    const api = HttpApi.make("prepared").add(
      HttpApiGroup.make("users").add(
        HttpApiEndpoint.get("read", "/users/:id", {
          params: { id: Schema.Int },
          success: Schema.Int,
        })
      )
    );

    const client = yield* makeStubHttpClient(
      api,
      (request) =>
        new Response(request.url.split("/").at(-1), {
          headers: { "content-type": "application/json" },
        })
    );

    let encoded = 0;

    const http = createHttpApiQueryUtils(api, {
      client,
      keyPrefix: ["prepared"],
      keyEncoders: {
        users: {
          read: (input) => {
            encoded += 1;

            return input;
          },
        },
      },
    });

    const input = prepareInput(http.users.read, { params: { id: 7 } });
    const queryClient = yield* makeQueryClient();
    expect(
      yield* Effect.promise(
        async () =>
          await queryClient.query(http.users.read.queryOptions({ input }))
      )
    ).toBe(7);

    const metadata = yield* Effect.promise(
      async () =>
        await queryClient.query(
          configureUtils(http.users.read, {
            metadata: {
              interceptors: [async ({ next }) => await next()],
            },
          }).metadataOptions({ input })
        )
    );

    expect(metadata.data).toBe(7);
    expect(Object.isFrozen(metadata)).toBe(true);
    expect(encoded).toBe(1);
    expect(http.users.read.queryKey({ input })).toStrictEqual(
      http.users.read.queryKey({ input: { params: { id: 7 } } })
    );
  })
);
