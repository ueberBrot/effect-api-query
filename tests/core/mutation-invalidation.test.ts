import { describe, expect, it } from "@effect/vitest";
import { MutationObserver } from "@tanstack/query-core";
import * as Effect from "effect/Effect";

import { configureUtils } from "#effect-api-query";

import { captureFailure, captureUnhandledRejection } from "../fixtures/async";
import { makeMutationApp, rename } from "../fixtures/mutation-invalidation";
import {
  expectedTargets,
  observeTargets,
  Rules,
} from "../fixtures/mutation-targets";

describe("invalidates", () => {
  it.effect.prop(
    "selects the last explicit invalidation in the most specific scope",
    { rules: Rules },
    ({ rules }) =>
      Effect.gen(function* selectTargets() {
        expect(yield* observeTargets(rules)).toStrictEqual(
          expectedTargets(rules)
        );
      }),
    { arbitrary: { runs: 50 } }
  );

  it.effect("invalidates the listed nodes after a successful mutation", () =>
    Effect.gen(function* invalidateNodes() {
      const { invalidated, mutate, rpc } = yield* makeMutationApp();

      const users = configureUtils(rpc.users, {
        paths: { rename: { mutation: { invalidates: [rpc.users] } } },
      });

      yield* mutate(users.rename);
      expect(invalidated()).toStrictEqual(["first", "second"]);
    })
  );

  it.effect("chooses targets from the result and the input", () =>
    Effect.gen(function* invalidateFromResult() {
      const { invalidated, mutate, rpc } = yield* makeMutationApp();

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

      yield* mutate(configured);
      expect(invalidated()).toStrictEqual(["first", "audit"]);
    })
  );

  it.effect("keeps the cache when the mutation fails", () =>
    Effect.gen(function* keepAfterFailure() {
      const { invalidated, observeRename, rpc } = yield* makeMutationApp();

      const configured = configureUtils(rpc.users.rename, {
        mutation: { invalidates: [rpc] },
      });

      const mutation = observeRename(configured);

      yield* Effect.promise(
        async () =>
          await captureFailure(mutation.mutate({ id: 1, name: "taken" }))
      );
      expect(invalidated()).toStrictEqual([]);
    })
  );

  it.effect("survives callbacks that replace or follow the options", () =>
    Effect.gen(function* keepWithCallbacks() {
      const { invalidated, queryClient, rpc } = yield* makeMutationApp();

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
      const { invalidated, mutate, rpc } = yield* makeMutationApp();

      const shared = configureUtils(rpc, {
        mutation: { invalidates: [rpc.audit] },
      });

      const silent = configureUtils(shared, {
        paths: { "users.rename": { mutation: { invalidates: [] } } },
      });

      yield* mutate(silent.users.rename);
      expect(invalidated()).toStrictEqual([]);
      yield* mutate(shared.users.rename);
      expect(invalidated()).toStrictEqual(["audit"]);
    })
  );

  it.effect("finishes while an invalidated live query keeps streaming", () =>
    Effect.gen(function* finishWithLiveQuery() {
      const { queryClient, rpc, observeRename } = yield* makeMutationApp();

      const configured = configureUtils(rpc.users.rename, {
        mutation: { invalidates: [rpc.users] },
      });

      const live = rpc.users.watch.liveOptions();
      const watching = captureFailure(queryClient.query(live));

      const mutation = observeRename(configured);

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
      const { rpc } = yield* makeMutationApp();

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
      const { rpc, observeRename } = yield* makeMutationApp();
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

      const mutation = observeRename(configured);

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
