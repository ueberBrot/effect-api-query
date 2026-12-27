import { describe, expect, it } from "@effect/vitest";
import {
  MutationObserver,
  QueryClient,
  QueryObserver,
} from "@tanstack/query-core";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { configureUtils, createRpcQueryUtils } from "#effect-api-query";
import type { UtilsConfiguration } from "#effect-api-query";

import { gate } from "../fixtures/async";
import { makeRpcTestClient, makeWatchUtils } from "../fixtures/effect-rpc";
import { makeQueryClient } from "../fixtures/query-cache";

const around =
  (calls: string[], label: string) =>
  async <Data>({ next: execute }: { readonly next: () => Promise<Data> }) => {
    calls.push(`${label} start`);
    const result = await execute();
    calls.push(`${label} end`);

    return result;
  };

const rpcGroup = RpcGroup.make(Rpc.make("users.get", { success: Schema.Int }));

const ScopeOptions = Schema.Struct({
  staleTime: Schema.optionalKey(Schema.Literals([0, 100, 200])),
  retry: Schema.optionalKey(Schema.Literals([1, 2])),
});

const Scope = Schema.Literals(["tree", "branch", "leaf"]);

it.effect.prop(
  "applies the most specific defined option and nests interceptors by scope in every configuration order",
  {
    scopes: Schema.Struct({
      tree: ScopeOptions,
      branch: ScopeOptions,
      leaf: ScopeOptions,
    }),
    order: Schema.Tuple([Scope, Scope, Scope]).check(Schema.isUnique()),
  },
  ({ scopes, order }) =>
    Effect.gen(function* composition() {
      const base = createRpcQueryUtils(rpcGroup, {
        client: yield* makeRpcTestClient(rpcGroup, {
          "users.get": () => Effect.succeed(42),
        }),
      });

      const calls: string[] = [];
      let configured = base;

      for (const scope of order) {
        const { staleTime, retry } = scopes[scope];
        const interceptors = [around(calls, scope)];

        const options = {
          query: {
            ...(staleTime !== undefined && { staleTime }),
            interceptors,
          },
          mutation: { ...(retry !== undefined && { retry }), interceptors },
        };

        if (scope === "tree") {
          configured = configureUtils(configured, options);
        } else if (scope === "branch") {
          configured = configureUtils(configured, {
            paths: { users: options },
          });
        } else {
          configured = configureUtils(configured, {
            paths: { "users.get": options },
          });
        }
      }

      const { tree, branch, leaf } = scopes;
      const queryClient = yield* makeQueryClient();
      const query = configured.users.get.queryOptions();
      const mutation = configured.users.get.mutationOptions();

      expect({
        staleTime: queryClient.defaultQueryOptions(query).staleTime,
        retry: mutation.retry,
        baseStaleTime: queryClient.defaultQueryOptions(
          base.users.get.queryOptions()
        ).staleTime,
        baseRetry: base.users.get.mutationOptions().retry,
      }).toStrictEqual({
        staleTime: leaf.staleTime ?? branch.staleTime ?? tree.staleTime,
        retry: leaf.retry ?? branch.retry ?? tree.retry,
        baseStaleTime: undefined,
        baseRetry: undefined,
      });

      for (const run of [
        async () => await queryClient.query(query),
        async () => await new MutationObserver(queryClient, mutation).mutate(),
      ]) {
        calls.length = 0;
        yield* Effect.promise(run);
        expect(calls).toStrictEqual([
          "tree start",
          "branch start",
          "leaf start",
          "leaf end",
          "branch end",
          "tree end",
        ]);
      }
    }),
  { arbitrary: { runs: 50 } }
);

it.effect(
  "snapshots configuration and lets later same-scope policies replace defaults",
  () =>
    Effect.gen(function* snapshots() {
      const client = yield* makeRpcTestClient(rpcGroup, {
        "users.get": () => Effect.succeed(42),
      });

      const base = createRpcQueryUtils(rpcGroup, {
        client,
        keyPrefix: ["snapshot"],
      });

      const calls: string[] = [];

      const settings = {
        query: {
          staleTime: 100,
          retry: 3,
          interceptors: [around(calls, "original")],
        },
        mutation: { retry: 3 },
      };

      const queryClient = new QueryClient();
      const first = configureUtils(base.users.get, settings);
      settings.query.staleTime = 999;
      settings.query.interceptors.push(around(calls, "later"));
      settings.mutation.retry = 999;
      expect({
        staleTime: queryClient.defaultQueryOptions(first.queryOptions())
          .staleTime,
        retry: first.mutationOptions().retry,
      }).toStrictEqual({ staleTime: 100, retry: 3 });

      const next = configureUtils(first, {
        query: { staleTime: 200, retry: 1 },
      });

      expect({
        staleTime: queryClient.defaultQueryOptions(next.queryOptions())
          .staleTime,
        retry: next.queryOptions().retry,
        mutationRetry: next.mutationOptions().retry,
        originalRetry: first.queryOptions().retry,
      }).toStrictEqual({
        staleTime: 200,
        retry: 1,
        mutationRetry: 3,
        originalRetry: 3,
      });
      expect(
        yield* Effect.promise(
          async () => await queryClient.query(next.queryOptions())
        )
      ).toBe(42);
      expect(calls).toStrictEqual(["original start", "original end"]);
      queryClient.clear();
    })
);

it.effect(
  "counts a leaf as one scope whether it is configured by path or directly",
  () =>
    Effect.gen(function* countsOneScope() {
      const base = createRpcQueryUtils(rpcGroup, {
        client: yield* makeRpcTestClient(rpcGroup, {
          "users.get": () => Effect.succeed(42),
        }),
      });

      const queryClient = yield* makeQueryClient();
      const calls: string[] = [];

      const record = (label: string) => () => {
        calls.push(label);
      };

      const first = {
        mutation: { callbacks: "compose", onSuccess: record("first") },
      } as const;

      const leaves = {
        rootPath: configureUtils(base, { paths: { "users.get": first } }).users
          .get,
        branchPath: configureUtils(base.users, { paths: { get: first } }).get,
        direct: configureUtils(base.users.get, first),
      };

      for (const leaf of Object.values(leaves)) {
        const next = configureUtils(leaf, {
          mutation: { onSuccess: record("second") },
        });

        yield* Effect.promise(
          async () =>
            await new MutationObserver(
              queryClient,
              next.mutationOptions()
            ).mutate()
        );
      }

      expect(calls).toStrictEqual(["second", "second", "second"]);
    })
);

describe.each(["query", "streamed", "live"] as const)(
  "a %s cancelled while its outer interceptor waits",
  (view) => {
    it.effect("runs neither the inner interceptor nor the request", () =>
      Effect.gen(function* cancelOuterInterceptor() {
        const entered = yield* Deferred.make<boolean>();
        const release = gate();
        const rejected = yield* Deferred.make<unknown>();
        const calls: string[] = [];

        const { watch } = yield* makeWatchUtils(() => {
          calls.push("request");

          return Stream.succeed(1);
        }, ["cancelled-interceptor"]);

        const { get } = createRpcQueryUtils(rpcGroup, {
          client: yield* makeRpcTestClient(rpcGroup, {
            "users.get": () => {
              calls.push("request");

              return Effect.succeed(1);
            },
          }),
        }).users;

        const interceptors = [
          async <Data>({ next }: { readonly next: () => Promise<Data> }) => {
            Deferred.doneUnsafe(entered, Exit.succeed(true));
            await release.promise;

            try {
              return await next();
            } catch (error) {
              Deferred.doneUnsafe(rejected, Exit.succeed(error));
              throw error;
            }
          },
          around(calls, "inner"),
        ];

        const queryClient = yield* makeQueryClient();

        const options = {
          query: () =>
            configureUtils(get, { query: { interceptors } }).queryOptions(),
          streamed: () =>
            configureUtils(watch, {
              streamed: { interceptors },
            }).streamedOptions({ maxChunks: 1 }),
          live: () =>
            configureUtils(watch, { live: { interceptors } }).liveOptions(),
        }[view]();

        const stop = new QueryObserver<unknown>(queryClient, {
          queryKey: options.queryKey,
          queryFn: options.queryFn,
          retry: false,
        }).subscribe(() => {});

        yield* Deferred.await(entered);
        stop();
        release.open();
        expect(yield* Deferred.await(rejected)).toMatchObject({
          name: "AbortError",
        });
        expect(calls).toStrictEqual([]);
      })
    );
  }
);

it.effect(
  "clears inherited optional stream controls with explicit undefined",
  () =>
    Effect.gen(function* clearsStreamControls() {
      const streamGroup = RpcGroup.make(
        Rpc.make("events", { success: Schema.Int, stream: true })
      );

      const client = yield* makeRpcTestClient(streamGroup, {
        events: () => Stream.empty,
      });

      const base = createRpcQueryUtils(streamGroup, {
        client,
        keyPrefix: ["clear-controls"],
      });

      const first = configureUtils(base, {
        streamed: {
          maxChunks: 2,
          refetchMode: "append",
          publicationMaxWaitMs: 50,
        },
      });

      const next = configureUtils(first.events, {
        streamed: { refetchMode: undefined, publicationMaxWaitMs: undefined },
      });

      const expected = base.events.streamedKey({
        maxChunks: 2,
        refetchMode: "reset",
      });

      expect(next.streamedKey()).toStrictEqual(expected);
      expect(next.streamedOptions().queryKey).toStrictEqual(expected);
      expect(first.events.streamedKey()).not.toStrictEqual(expected);
      expect(
        first.events.streamedKey({
          refetchMode: undefined,
          publicationMaxWaitMs: undefined,
        })
      ).toStrictEqual(
        first.events.streamedOptions({
          refetchMode: undefined,
          publicationMaxWaitMs: undefined,
        }).queryKey
      );
    })
);

for (const composeRoot of [false, true]) {
  it.effect(
    `applies each mutation scope's callback policy (root compose: ${composeRoot})`,
    () =>
      Effect.gen(function* composesOwnedCallbacks() {
        const client = yield* makeRpcTestClient(rpcGroup, {
          "users.get": () => Effect.succeed(42),
        });

        const calls: string[] = [];

        const base = createRpcQueryUtils(rpcGroup, {
          client,
          keyPrefix: ["scope-callbacks"],
        });

        const policy = {
          mutation: {
            callbacks: composeRoot ? "compose" : "replace",
            onSuccess: () => {
              calls.push("root");
            },
          },
          paths: {
            "users.get": {
              mutation: {
                callbacks: composeRoot ? "replace" : "compose",
                onSuccess: () => {
                  calls.push("leaf");
                },
              },
            },
          },
        } satisfies UtilsConfiguration<typeof base>;

        const configured = configureUtils(base, policy);
        const queryClient = yield* makeQueryClient();

        const mutation = new MutationObserver(
          queryClient,
          configured.users.get.mutationOptions(
            composeRoot
              ? {}
              : {
                  onSuccess: () => {
                    calls.push("local");
                  },
                }
          )
        );

        yield* Effect.promise(async () => await mutation.mutate());
        expect(calls).toStrictEqual(
          composeRoot ? ["root", "leaf"] : ["leaf", "local"]
        );
      })
  );
}

for (const replaceCallback of [false, true]) {
  it.effect(
    `merges repeated mutation settings at one scope (replace callback: ${replaceCallback})`,
    () =>
      Effect.gen(function* mergesScopeCallbacks() {
        const client = yield* makeRpcTestClient(rpcGroup, {
          "users.get": () => Effect.succeed(42),
        });

        const base = createRpcQueryUtils(rpcGroup, {
          client,
          keyPrefix: ["same-scope-callbacks"],
        });

        const calls: string[] = [];

        const first = configureUtils(base.users.get, {
          mutation: {
            callbacks: replaceCallback ? "compose" : "replace",
            onSuccess: () => {
              calls.push("first");
            },
          },
        });

        const second = replaceCallback
          ? configureUtils(first, {
              mutation: {
                callbacks: "replace",
                onSuccess: () => {
                  calls.push("second");
                },
              },
            })
          : configureUtils(first, {
              mutation: { callbacks: "compose", retry: 1 },
            });

        const queryClient = yield* makeQueryClient();
        yield* Effect.promise(
          async () =>
            await new MutationObserver(
              queryClient,
              second.mutationOptions()
            ).mutate()
        );
        expect(calls).toStrictEqual(replaceCallback ? ["second"] : ["first"]);
        calls.length = 0;
        yield* Effect.promise(
          async () =>
            await new MutationObserver(
              queryClient,
              second.mutationOptions({
                onSuccess: () => {
                  calls.push("local");
                },
              })
            ).mutate()
        );
        expect(calls).toStrictEqual(
          replaceCallback ? ["local"] : ["first", "local"]
        );
      })
  );
}

for (const overrideScope of [false, true]) {
  it.effect(
    `clears composed callbacks through explicit JavaScript overrides (scope: ${overrideScope})`,
    () =>
      Effect.gen(function* clearsComposedCallbacks() {
        const client = yield* makeRpcTestClient(rpcGroup, {
          "users.get": () => Effect.succeed(42),
        });

        const calls: string[] = [];

        const first = configureUtils(
          createRpcQueryUtils(rpcGroup, {
            client,
            keyPrefix: ["clear-callbacks"],
          }),
          {
            mutation: {
              callbacks: "compose",
              onSuccess: () => {
                calls.push("root");
              },
            },
          }
        );

        const override = {
          onSuccess: () => {
            calls.push("replacement");
          },
        };

        Object.defineProperty(override, "onSuccess", { value: undefined });

        const leaf = overrideScope
          ? configureUtils(first.users.get, { mutation: override })
          : first.users.get;

        const queryClient = yield* makeQueryClient();
        const options = leaf.mutationOptions(overrideScope ? {} : override);
        yield* Effect.promise(
          async () => await new MutationObserver(queryClient, options).mutate()
        );
        expect(calls).toStrictEqual([]);
      })
  );
}

it.effect("merges a path policy with a later policy on the same leaf", () =>
  Effect.gen(function* mergesPathAndLeafScope() {
    const client = yield* makeRpcTestClient(rpcGroup, {
      "users.get": () => Effect.succeed(42),
    });

    const calls: string[] = [];

    const record = (name: string) => ({
      onSuccess: () => {
        calls.push(name);
      },
    });

    const tree = configureUtils(createRpcQueryUtils(rpcGroup, { client }), {
      paths: {
        "users.get": { mutation: { callbacks: "compose", ...record("path") } },
      },
    });

    const leaf = configureUtils(tree.users.get, { mutation: record("leaf") });
    const queryClient = yield* makeQueryClient();
    yield* Effect.promise(
      async () =>
        await new MutationObserver(
          queryClient,
          leaf.mutationOptions(record("local"))
        ).mutate()
    );
    expect(calls).toStrictEqual(["leaf", "local"]);
  })
);

it.effect("retains callback-only scopes for later mutation policies", () =>
  Effect.gen(function* retainsCallbackMode() {
    const client = yield* makeRpcTestClient(rpcGroup, {
      "users.get": () => Effect.succeed(42),
    });

    const first = configureUtils(
      createRpcQueryUtils(rpcGroup, {
        client,
        keyPrefix: ["callback-only-scope"],
      }),
      {
        paths: {
          "users.get": { mutation: { callbacks: "compose" } },
        },
      }
    );

    const calls: string[] = [];

    const second = configureUtils(first, {
      paths: {
        "users.get": {
          mutation: {
            onSuccess: () => {
              calls.push("shared");
            },
          },
        },
      },
    });

    const queryClient = yield* makeQueryClient();
    yield* Effect.promise(
      async () =>
        await new MutationObserver(
          queryClient,
          second.users.get.mutationOptions({
            onSuccess: () => {
              calls.push("local");
            },
          })
        ).mutate()
    );
    expect(calls).toStrictEqual(["shared", "local"]);
  })
);

it.effect("preserves native failures from assembled mutation callbacks", () =>
  Effect.gen(function* callbackFailures() {
    const client = yield* makeRpcTestClient(rpcGroup, {
      "users.get": () => Effect.succeed(42),
    });

    const base = createRpcQueryUtils(rpcGroup, {
      client,
      keyPrefix: ["failure-policy"],
    });

    const calls: string[] = [];
    const failure = new Error("application callback failed");

    const leaf = configureUtils(base.users.get, {
      mutation: {
        callbacks: "compose",
        interceptors: [around(calls, "required")],
        onSuccess: () => {
          calls.push("shared success");
          throw failure;
        },
      },
    });

    const queryClient = yield* makeQueryClient();

    const mutation = new MutationObserver(
      queryClient,
      leaf.mutationOptions({
        onMutate: () => {
          calls.push("local prepare");

          return { previous: 7 };
        },
        onSuccess: () => {
          calls.push("local success");
        },
        onError: (error, _input, optimistic) => {
          expect(error).toBe(failure);
          expect(optimistic?.previous).toBe(7);
          calls.push("local error");
        },
        onSettled: () => {
          calls.push("local settled");
        },
      })
    );

    yield* Effect.promise(async () => {
      await expect(mutation.mutate()).rejects.toBe(failure);
    });
    expect(calls).toStrictEqual([
      "local prepare",
      "required start",
      "required end",
      "shared success",
      "local error",
      "local settled",
    ]);
    expect(mutation.getCurrentResult().status).toBe("error");
  })
);

it.effect("applies assembled tree, branch, leaf and call-site defaults", () =>
  Effect.gen(function* assembledOptions() {
    const client = yield* makeRpcTestClient(rpcGroup, {
      "users.get": () => Effect.succeed(42),
    });

    const base = createRpcQueryUtils(rpcGroup, {
      client,
      keyPrefix: ["assembled-options"],
    });

    const calls: string[] = [];

    const policy = {
      query: {
        staleTime: 100,
        interceptors: [around(calls, "tree")],
      },
      paths: {
        users: {
          query: {
            staleTime: 200,
            gcTime: 600,
            interceptors: [around(calls, "branch")],
          },
        },
        "users.get": {
          query: {
            staleTime: 300,
            interceptors: [around(calls, "leaf")],
          },
        },
      },
    } satisfies UtilsConfiguration<typeof base>;

    const configured = configureUtils(base, policy);

    const queryClient = yield* makeQueryClient({
      defaultOptions: { queries: { staleTime: 50, retry: false } },
    });

    const options = configured.users.get.queryOptions({
      staleTime: 0,
      initialData: 5,
      select: (value) => `value ${value}`,
    });

    const final = queryClient.defaultQueryOptions(options);
    expect({
      staleTime: final.staleTime,
      gcTime: final.gcTime,
      retry: final.retry,
      initialData: final.initialData,
    }).toStrictEqual({
      staleTime: 0,
      gcTime: 600,
      retry: false,
      initialData: 5,
    });
    expect(options.queryKey).toStrictEqual(base.users.get.queryKey());
    expect(
      yield* Effect.promise(async () => await queryClient.query(options))
    ).toBe("value 42");
    expect(queryClient.getQueryData(options.queryKey)).toBe(42);
    expect(calls).toStrictEqual([
      "tree start",
      "branch start",
      "leaf start",
      "leaf end",
      "branch end",
      "tree end",
    ]);
  })
);
