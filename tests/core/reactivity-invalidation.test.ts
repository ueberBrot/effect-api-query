import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";

import {
  holdRefetch,
  makeReactivityTest,
  startFlush,
} from "../fixtures/reactivity";
import {
  observeRefetches,
  expectedRefetches,
} from "../fixtures/reactivity-refetch";
import {
  expectedRouting,
  makeRoutingTest,
  observeRouting,
  Routing,
} from "../fixtures/reactivity-routing";

it.effect(
  "maps array and record keys to colocated filters with key prefix isolation",
  () =>
    Effect.gen(function* verifyBindings() {
      const { reactivity, flush, invalidated, seed } = yield* makeRoutingTest();

      reactivity.invalidateUnsafe(["users:2"]);
      yield* flush;
      expect(invalidated()).toStrictEqual([false, false, false, false]);

      reactivity.invalidateUnsafe(["users:1"]);
      yield* flush;
      expect(invalidated()).toStrictEqual([true, false, false, false]);

      seed();
      reactivity.invalidateUnsafe({ groups: [1] });
      yield* flush;
      expect(invalidated()).toStrictEqual([true, true, true, false]);
    })
);

it.effect(
  "coalesces synchronous and batched triggers for each binding per microtask",
  () =>
    Effect.gen(function* verifyCoalescing() {
      const { queryClient, reactivity, bind } = yield* makeReactivityTest();
      const key = ["users"];
      queryClient.setQueryData(key, 1);
      let matches = 0;

      const bridge = yield* bind([
        {
          keys: ["users:1", "users:2"],
          filter: {
            queryKey: key,
            refetchType: "none",
            predicate: () => {
              matches += 1;

              return true;
            },
          },
        },
      ]);

      reactivity.invalidateUnsafe(["users:1"]);
      reactivity.invalidateUnsafe(["users:2"]);
      yield* reactivity.withBatch(
        reactivity
          .invalidate(["users:1"])
          .pipe(Effect.andThen(reactivity.invalidate(["users:2"])))
      );
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false);

      yield* bridge.flush;
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
      expect(matches).toBe(1);

      yield* Effect.promise(async () => {
        reactivity.invalidateUnsafe(["users:1"]);
        await Promise.resolve();
        reactivity.invalidateUnsafe(["users:2"]);
      });
      yield* bridge.flush;
      expect(matches).toBe(3);
    })
);

it.effect(
  "drops queued invalidations and ignores triggers while inactive",
  () =>
    Effect.gen(function* verifyGuard() {
      const { queryClient, reactivity, bind } = yield* makeReactivityTest();
      const key = ["users"];
      queryClient.setQueryData(key, 1);
      let active = true;

      const bridge = yield* bind(
        [{ keys: ["users:1"], filter: { queryKey: key, refetchType: "none" } }],
        { isActive: () => active }
      );

      reactivity.invalidateUnsafe(["users:1"]);
      yield* bridge.flush;
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);

      queryClient.setQueryData(key, 1);
      reactivity.invalidateUnsafe(["users:1"]);
      active = false;
      yield* bridge.flush;
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false);

      reactivity.invalidateUnsafe(["users:1"]);
      active = true;
      yield* bridge.flush;
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false);
    })
);

it.effect("strips undefined record entries and ignores empty bindings", () =>
  Effect.gen(function* verifyRecordKeys() {
    const { reactivity, flush, invalidated } = yield* makeRoutingTest();

    reactivity.invalidateUnsafe(["missing"]);
    yield* flush;
    expect(invalidated()).toStrictEqual([false, false, false, false]);

    reactivity.invalidateUnsafe({ groups: [1] });
    yield* flush;
    expect(invalidated()).toStrictEqual([true, true, true, false]);
  })
);

it.effect.prop(
  "routes a batch once per binding and isolates other prefixes",
  Routing.fields,
  (sample) =>
    Effect.gen(function* routes() {
      expect(yield* observeRouting(sample)).toStrictEqual(
        expectedRouting(sample)
      );
    }),
  { arbitrary: { runs: 50 } }
);

it.effect(
  "keeps flush pending for a sibling after the first refetch rejects",
  () =>
    Effect.gen(function* verifyRefetchWait() {
      const pass = {
        selection: "prefix",
        errors: "inherit",
        last: "success",
      } as const;

      expect(yield* observeRefetches(pass)).toStrictEqual(
        expectedRefetches(pass)
      );
    })
);

it.effect(
  "reports native refetch failures using default and per-binding options during mutations",
  () =>
    Effect.gen(function* verifyErrorReporting() {
      const { queryClient, reactivity, bind } = yield* makeReactivityTest();
      const runPromise = Effect.runPromiseWith(yield* Effect.context());
      const started = yield* Deferred.make<undefined>();
      const release = yield* Deferred.make<undefined>();
      const rejection = new Error("refetch failed");
      const predicateFailure = new Error("filter failed");
      const errors: unknown[] = [];
      const user = ["user"];
      const groupKey = ["group"];

      for (const key of [user, groupKey]) {
        queryClient.setQueryDefaults(key, {
          queryFn: async () => await Promise.reject(rejection),
          retry: false,
        });
        queryClient.setQueryData(key, 1);
      }

      const bridge = yield* bind(
        [
          {
            keys: ["users:1"],
            filter: [
              { queryKey: user, refetchType: "all" },
              {
                queryKey: user,
                predicate: () => {
                  throw predicateFailure;
                },
              },
            ],
          },
          {
            keys: ["groups"],
            filter: { queryKey: groupKey, refetchType: "all" },
            options: { throwOnError: false },
          },
        ],
        {
          invalidateOptions: { throwOnError: true },
          onError: (error) => {
            errors.push(error);
            throw new Error("reporter failed");
          },
        }
      );

      const mutation = queryClient.getMutationCache().build(queryClient, {
        mutationFn: async () => {
          await runPromise(
            Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Deferred.await(release))
            )
          );
        },
      });

      const running = mutation.execute(undefined);

      try {
        yield* Deferred.await(started);
        reactivity.invalidateUnsafe(["users:1", "groups"]);
        yield* bridge.flush;
        expect(
          [user, groupKey].map((key) => queryClient.getQueryState(key)?.error)
        ).toStrictEqual([rejection, rejection]);
        expect(errors).toHaveLength(2);
        expect(errors).toContain(rejection);
        expect(errors).toContain(predicateFailure);
      } finally {
        yield* Deferred.succeed(release, undefined);
        yield* Effect.promise(async () => {
          await running;
        });
      }
    })
);

it.effect(
  "isolates a failing binding and drains the refetch across concurrent flush waiters",
  () =>
    Effect.gen(function* verifyInFlightCoalescing() {
      const { queryClient, reactivity, bind } = yield* makeReactivityTest();
      const reported = yield* Deferred.make<unknown>();
      const failure = new Error("filter failed");
      const user = ["user"];
      const groupKey = ["group"];
      let groupMatches = 0;

      const refetch = holdRefetch(queryClient, user);
      queryClient.setQueryData(groupKey, 1);

      const bridge = yield* bind(
        [
          { keys: ["users:1"], filter: { queryKey: user, refetchType: "all" } },
          {
            keys: ["users:1"],
            get filter(): never {
              throw failure;
            },
          },
          {
            keys: { groups: [1, 2] },
            filter: {
              queryKey: groupKey,
              refetchType: "none",
              predicate: () => {
                groupMatches += 1;

                return true;
              },
            },
          },
        ],
        {
          onError: (error) => {
            Deferred.doneUnsafe(reported, Exit.succeed(error));
          },
        }
      );

      reactivity.invalidateUnsafe(["users:1"]);
      yield* refetch.started;
      expect(yield* Deferred.await(reported)).toBe(failure);

      const firstWaiter = yield* startFlush(bridge.flush);

      const secondWaiter = yield* startFlush(bridge.flush);

      reactivity.invalidateUnsafe({ groups: [1] });
      reactivity.invalidateUnsafe({ groups: [2] });
      yield* Effect.promise(async () => {
        await Promise.resolve();
      });

      const beforeRelease = {
        invalidated: queryClient.getQueryState(groupKey)?.isInvalidated,
        matches: groupMatches,
        flushed: firstWaiter.pollUnsafe() !== undefined,
      };

      yield* refetch.finish;
      expect(beforeRelease).toStrictEqual({
        invalidated: true,
        matches: 1,
        flushed: false,
      });

      yield* Fiber.join(firstWaiter);
      yield* Fiber.join(secondWaiter);

      expect(queryClient.getQueryData(user)).toBe(2);
      expect(groupMatches).toBe(1);
    })
);

it.effect("removes earlier registrations when a later binding fails", () =>
  Effect.gen(function* verifyFailedSetup() {
    const { queryClient, reactivity, bind } = yield* makeReactivityTest();
    const failure = new Error("unreadable keys");
    const filter = { queryKey: ["users"], refetchType: "none" } as const;
    queryClient.setQueryData(["users"], 1);

    const setup = yield* Effect.exit(
      bind([
        { keys: ["groups"], filter },
        {
          get keys(): readonly "groups"[] {
            throw failure;
          },
          filter,
        },
      ])
    );

    const other = yield* bind([
      {
        keys: ["groups"],
        filter: { queryKey: ["other"], refetchType: "none" },
      },
    ]);

    reactivity.invalidateUnsafe(["groups"]);
    yield* other.flush;

    expect(setup).toStrictEqual(Exit.die(failure));
    expect(queryClient.getQueryState(["users"])?.isInvalidated).toBe(false);
  })
);

it.effect(
  "drops queued work on Scope closure and waits for a started refetch to report its failure",
  () =>
    Effect.gen(function* verifyScopeCloseDuringInFlight() {
      const { queryClient, reactivity, bind, close } =
        yield* makeReactivityTest();

      const failure = new Error("refetch failed after scope closure");
      const errors: unknown[] = [];
      const user = ["user"];
      const groupKey = ["group"];

      const refetch = holdRefetch(queryClient, user);
      queryClient.setQueryData(groupKey, 1);

      const bridge = yield* bind(
        [
          { keys: ["users:1"], filter: { queryKey: user, refetchType: "all" } },
          {
            keys: ["groups"],
            filter: { queryKey: groupKey, refetchType: "none" },
          },
        ],
        {
          invalidateOptions: { throwOnError: true },
          onError: (error) => {
            errors.push(error);
          },
        }
      );

      reactivity.invalidateUnsafe(["users:1"]);
      yield* refetch.started;

      const waiter = yield* startFlush(bridge.flush);

      reactivity.invalidateUnsafe(["groups"]);

      yield* close;

      const beforeRelease = {
        invalidated: queryClient.getQueryState(groupKey)?.isInvalidated,
        flushed: waiter.pollUnsafe() !== undefined,
      };

      yield* refetch.fail(failure);
      yield* Fiber.join(waiter);
      expect(beforeRelease).toStrictEqual({
        invalidated: false,
        flushed: false,
      });
      expect(errors).toStrictEqual([failure]);
    })
);

it.effect(
  "reports a deferred guard failure and dispatches later triggers",
  () =>
    Effect.gen(function* verifyDeferredGuardFailure() {
      const { queryClient, reactivity, bind } = yield* makeReactivityTest();
      const key = ["users"];
      const failure = new Error("guard failed");
      const errors: unknown[] = [];
      let checks = 0;
      queryClient.setQueryData(key, 1);

      const bridge = yield* bind(
        [{ keys: ["users:1"], filter: { queryKey: key, refetchType: "none" } }],
        {
          isActive: () => {
            checks += 1;

            if (checks === 2) {
              throw failure;
            }

            return true;
          },
          onError: (error) => {
            errors.push(error);
          },
        }
      );

      reactivity.invalidateUnsafe(["users:1"]);
      yield* bridge.flush;
      expect(errors).toStrictEqual([failure]);
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false);

      reactivity.invalidateUnsafe(["users:1"]);
      yield* bridge.flush;
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    })
);
