import { describe, expect, it } from "@effect/vitest";
import { MutationObserver, QueryClient } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { configureUtils, createRpcQueryUtils } from "#effect-api-query";

import { captureFailure, captureUnhandledRejection } from "../fixtures/async";
import { makeRpcTestClient } from "../fixtures/effect-rpc";

const User = Schema.Struct({ id: Schema.Int, name: Schema.String });

const group = RpcGroup.make(
  Rpc.make("users.get", { payload: { id: Schema.Int }, success: User }),
  Rpc.make("users.watch", { success: User, stream: true }),
  Rpc.make("users.rename", {
    payload: { id: Schema.Int, name: Schema.String },
    success: User,
    error: Schema.Literal("name-taken"),
  }),
  Rpc.make("audit.list", { success: Schema.Array(Schema.String) })
);

const makeApp = Effect.fnUntraced(function* makeApp() {
  const client = yield* makeRpcTestClient(group, {
    "users.get": ({ id }) => Effect.succeed({ id, name: "Ada" }),
    "users.watch": () =>
      Stream.concat(Stream.succeed({ id: 1, name: "Ada" }), Stream.never),
    "users.rename": ({ id, name }) =>
      name === "taken"
        ? Effect.fail("name-taken" as const)
        : Effect.succeed({ id, name }),
    "audit.list": () => Effect.succeed([]),
  });

  const rpc = createRpcQueryUtils(group, { client });
  const queryClient = new QueryClient();
  const first = rpc.users.get.queryKey({ input: { id: 1 } });
  const second = rpc.users.get.queryKey({ input: { id: 2 } });
  const audit = rpc.audit.list.queryKey();
  queryClient.setQueryData(first, { id: 1, name: "Ada" });
  queryClient.setQueryData(second, { id: 2, name: "Grace" });
  queryClient.setQueryData(audit, []);

  const invalidated = () =>
    Object.entries({ first, second, audit })
      .filter(
        ([, key]) => queryClient.getQueryState(key)?.isInvalidated === true
      )
      .map(([name]) => name);

  return { invalidated, queryClient, rpc };
});

const rename = { id: 1, name: "Lovelace" };

describe("invalidates", () => {
  it.effect("invalidates the listed nodes after a successful mutation", () =>
    Effect.gen(function* invalidateNodes() {
      const { invalidated, queryClient, rpc } = yield* makeApp();

      const users = configureUtils(rpc.users, {
        paths: { rename: { mutation: { invalidates: [rpc.users] } } },
      });

      const mutation = new MutationObserver(
        queryClient,
        users.rename.mutationOptions()
      );

      yield* Effect.promise(async () => await mutation.mutate(rename));
      expect(invalidated()).toStrictEqual(["first", "second"]);
    })
  );

  it.effect("chooses targets from the result and the input", () =>
    Effect.gen(function* invalidateFromResult() {
      const { invalidated, queryClient, rpc } = yield* makeApp();

      const configured = configureUtils(rpc.users.rename, {
        mutation: {
          invalidates: ({ data, input }) => [
            rpc.users.get.queryFilter({
              view: "query",
              input: { id: data.id },
            }),
            ...(input.name === "Lovelace" ? [rpc.audit] : []),
          ],
        },
      });

      const mutation = new MutationObserver(
        queryClient,
        configured.mutationOptions()
      );

      yield* Effect.promise(async () => await mutation.mutate(rename));
      expect(invalidated()).toStrictEqual(["first", "audit"]);
    })
  );

  it.effect("keeps the cache when the mutation fails", () =>
    Effect.gen(function* keepAfterFailure() {
      const { invalidated, queryClient, rpc } = yield* makeApp();

      const configured = configureUtils(rpc.users.rename, {
        mutation: { invalidates: [rpc] },
      });

      const mutation = new MutationObserver(
        queryClient,
        configured.mutationOptions()
      );

      yield* Effect.promise(
        async () =>
          await captureFailure(mutation.mutate({ id: 1, name: "taken" }))
      );
      expect(invalidated()).toStrictEqual([]);
    })
  );

  it.effect("survives callbacks that replace or follow the options", () =>
    Effect.gen(function* keepWithCallbacks() {
      const { invalidated, queryClient, rpc } = yield* makeApp();

      const configured = configureUtils(rpc.users.rename, {
        mutation: { invalidates: [rpc.audit] },
      });

      const seen: string[] = [];

      const mutation = new MutationObserver(queryClient, {
        ...configured.mutationOptions(),
        onSuccess: ({ name }) => {
          seen.push(name, ...invalidated());
        },
      });

      yield* Effect.promise(async () => await mutation.mutate(rename));
      expect(seen).toStrictEqual(["Lovelace", "audit"]);
    })
  );

  it.effect("uses the most specific list", () =>
    Effect.gen(function* overrideInvalidation() {
      const { invalidated, queryClient, rpc } = yield* makeApp();

      const mutate = async (configured: typeof rpc) => {
        const mutation = new MutationObserver(
          queryClient,
          configured.users.rename.mutationOptions()
        );

        await mutation.mutate(rename);

        return invalidated();
      };

      const shared = configureUtils(rpc, {
        mutation: { invalidates: [rpc.audit] },
      });

      const silent = configureUtils(shared, {
        paths: { "users.rename": { mutation: { invalidates: [] } } },
      });

      const first = yield* Effect.promise(async () => await mutate(silent));
      expect(first).toStrictEqual([]);
      const second = yield* Effect.promise(async () => await mutate(shared));
      expect(second).toStrictEqual(["audit"]);
    })
  );

  it.effect("finishes while an invalidated live query keeps streaming", () =>
    Effect.gen(function* finishWithLiveQuery() {
      const { queryClient, rpc } = yield* makeApp();

      const configured = configureUtils(rpc.users.rename, {
        mutation: { invalidates: [rpc.users] },
      });

      const live = rpc.users.watch.liveOptions();
      const watching = captureFailure(queryClient.query(live));

      const mutation = new MutationObserver(
        queryClient,
        configured.mutationOptions()
      );

      const result = yield* Effect.promise(
        async () => await mutation.mutate(rename)
      );

      expect(result.name).toBe("Lovelace");
      yield* Effect.promise(async () => {
        await queryClient.cancelQueries(live);
        await watching;
      });
    })
  );

  it.effect("rejects values that are not targets", () =>
    Effect.gen(function* rejectTargets() {
      const { rpc } = yield* makeApp();

      expect(() =>
        configureUtils(rpc.users.rename, {
          // @ts-expect-error A list or a function is required.
          mutation: { invalidates: rpc.users },
        })
      ).toThrow("invalidates must be an array or a function");
      expect(() =>
        configureUtils(rpc.users.rename, {
          // @ts-expect-error A key is not a target.
          mutation: { invalidates: [["users"]] },
        })
      ).toThrow(
        "invalidates accepts utility trees, branches, leaves, and query filters"
      );
    })
  );

  it.effect("keeps the result when the target function throws", () =>
    Effect.gen(function* throwInTargetFunction() {
      const { queryClient, rpc } = yield* makeApp();
      const failure = new Error("Unknown target");

      const configured = configureUtils(rpc.users.rename, {
        mutation: {
          retry: 1,
          retryDelay: 0,
          invalidates: () => {
            throw failure;
          },
        },
      });

      const mutation = new MutationObserver(
        queryClient,
        configured.mutationOptions()
      );

      const reported = yield* Effect.promise(
        async () =>
          await captureUnhandledRejection(
            async () => await mutation.mutate(rename)
          )
      );

      expect(reported).toBe(failure);
      expect(mutation.getCurrentResult()).toMatchObject({
        status: "success",
        data: { name: "Lovelace" },
        failureCount: 0,
      });
    })
  );
});
