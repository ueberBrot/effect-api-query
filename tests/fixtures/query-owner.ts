import { setImmediate } from "node:timers/promises";

import {
  MutationCache,
  MutationObserver,
  QueryCache,
} from "@tanstack/query-core";
import type { QueryClientConfig } from "@tanstack/query-core";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { acquireQueryOwner } from "#effect-api-query/advanced";
import type { QueryOwnerSetup } from "#effect-api-query/advanced";

import { captureFailure, gate } from "./async";

export const acquireEmptyOwner = async () =>
  await acquireQueryOwner(async () => await Promise.resolve(null));

export const acquireTransportOwner = async (events: string[]) =>
  await acquireQueryOwner(
    async (setup) =>
      await setup.acquire(
        () => "transport",
        () => {
          events.push("released");
        }
      )
  );

export const RetirementCase = Schema.Struct({
  order: Schema.Literals(["write-first", "read-first"]),
  nested: Schema.Boolean,
  readFails: Schema.Boolean,
  writeFails: Schema.Boolean,
  releases: Schema.Literals(["neither", "client", "scope", "both"]),
});

export type Retirement = typeof RetirementCase.Type;

export const acquireResources = async (
  setup: QueryOwnerSetup,
  events: string[],
  releases: Retirement["releases"],
  onClosing?: { readonly entered: () => void; readonly finish: Promise<void> }
) => {
  const release = async (name: "client" | "scope") => {
    events.push(name);

    if (onClosing !== undefined && name === "client") {
      onClosing.entered();
      await onClosing.finish;
    }

    if (releases === "both" || releases === name) {
      throw new Error(name);
    }
  };

  const borrow = {
    dispose: async () => {
      await release("scope");
    },
  };

  const same = setup.borrow(borrow) === borrow;

  const hold = async (key: "client" | "scope") =>
    await setup.acquire(() => key, release);

  const scope = await hold("scope");
  const client = await hold("client");

  return same && scope === "scope" && client === "client";
};

export const expectedReleaseFailures = (mode: Retirement["releases"]) => {
  if (mode === "neither") {
    return [];
  }

  return mode === "both" ? ["client", "scope"] : [mode];
};

export const expectedRetirement = ({
  order,
  readFails,
  writeFails,
  releases,
}: Retirement) => {
  const errors = [
    ...(readFails ? ["read"] : []),
    ...(writeFails ? ["write"] : []),
    ...expectedReleaseFailures(releases),
  ];

  const work = order === "write-first" ? ["write", "read"] : ["read", "write"];

  return {
    active: false,
    shared: true,
    borrowed: true,
    late: ["QueryOwnerRetiredError", "QueryOwnerRetiredError"],
    during: ["seed", "abort", work[0]],
    beforeLast: ["seed", "abort", ...work, "clear", "client"],
    events: ["seed", "abort", ...work, "clear", "client", "scope"],
    errors,
  };
};

export const reportedOnce = (
  result: AggregateError,
  failure: Error | Cause.Cause<unknown>
) => result.errors.length === 1 && result.errors[0] === failure;

export const ownerFailures = (result: AggregateError | undefined) => {
  if (result instanceof AggregateError) {
    const errors: readonly unknown[] = result.errors;

    return errors.map((error) =>
      error instanceof Error ? error.message : "unexpected"
    );
  }

  return [];
};

export const observeRetirement = ({
  order,
  nested,
  readFails,
  writeFails,
  releases,
}: Retirement) =>
  Effect.promise(async () => {
    const events: string[] = [];
    const key = ["tenant"];
    const finishQuery = gate();
    const finishMutation = gate();
    const acquired = gate();
    const closing = gate();
    const finish = gate();

    const owner = await acquireQueryOwner(
      async (setup) =>
        await acquireResources(setup, events, releases, {
          entered: closing.open,
          finish: finish.promise,
        })
    );

    const { queryClient } = owner;
    owner.commit((cache) => {
      cache.setQueryData(key, "private");
      events.push("seed");
    });

    const cache = queryClient.getQueryCache();
    const tenant = cache.find({ queryKey: key });

    const stop = cache.subscribe((event) => {
      if (event.type === "removed" && event.query === tenant) {
        events.push("clear");
      }
    });

    const query = captureFailure(
      queryClient.query({
        queryKey: ["activity"],
        retry: false,
        queryFn: async ({ signal }) =>
          await owner.runQuery(async () => {
            signal.addEventListener(
              "abort",
              () => {
                events.push("abort");
              },
              { once: true }
            );
            acquired.open();
            await finishQuery.promise;
            events.push("read");

            if (readFails) {
              throw new Error("read");
            }

            throw signal.reason;
          }, signal),
      })
    );

    await acquired.promise;

    const write = async () => {
      if (nested) {
        void owner.dispose();
      }

      await finishMutation.promise;
      events.push("write");

      if (writeFails) {
        throw new Error("write");
      }
    };

    const mutation = captureFailure(
      owner.runMutation(
        nested
          ? async () => {
              await owner.runMutation(write);
            }
          : write
      )
    );

    const disposed = owner.dispose();
    const active = owner.isActive();
    const failures = captureFailure(disposed);

    owner.commit(() => {
      events.push("late");
    });

    const refused = async () => {
      await Promise.resolve();
      events.push("late");
    };

    const outcomes = await Promise.all([
      captureFailure(owner.runQuery(refused, new AbortController().signal)),
      captureFailure(owner.runMutation(refused)),
    ]);

    const late = outcomes.map((outcome) =>
      outcome instanceof Error ? outcome.name : "ran"
    );

    await setImmediate();
    const writeFirst = order === "write-first";
    const first = writeFirst ? finishMutation : finishQuery;
    const second = writeFirst ? finishQuery : finishMutation;
    first.open();
    await setImmediate();
    const during = [...events];
    second.open();
    await closing.promise;
    await setImmediate();
    const beforeLast = [...events];
    finish.open();
    const outcome = await failures;

    const errors =
      outcome instanceof AggregateError || outcome === undefined
        ? ownerFailures(outcome)
        : ["unexpected"];

    await Promise.all([query, mutation]);
    stop();

    return {
      active,
      shared: owner.dispose() === disposed,
      borrowed: owner.resources,
      late,
      during,
      beforeLast,
      events,
      errors,
    };
  });

export const cacheChoices = ["default", "query", "mutation", "both"] as const;

export const observeOwnerCaches = (choice: (typeof cacheChoices)[number]) =>
  Effect.promise(async () => {
    const observed: string[] = [];

    const config: QueryClientConfig = {};

    if (choice === "query" || choice === "both") {
      config.queryCache = new QueryCache({
        onSuccess: () => {
          observed.push("fetched");
        },
      });
    }

    if (choice === "mutation" || choice === "both") {
      config.mutationCache = new MutationCache({
        onSuccess: () => {
          observed.push("saved");
        },
      });
    }

    const create = async (tenant: string) =>
      await acquireQueryOwner(
        async () => await Promise.resolve(tenant),
        config
      );

    const old = await create("old");
    const next = await create("next");
    const { queryClient } = next;

    try {
      const key = ["private"];
      old.queryClient.setQueryData(key, old.resources);
      const previous = queryClient.getQueryData(key);

      await queryClient.query({ queryKey: key, queryFn: () => next.resources });
      await new MutationObserver(queryClient, {
        mutationFn: async () => await Promise.resolve(next.resources),
      }).mutate();
      await old.dispose();
      const queries = queryClient.getQueryCache();
      const mutations = queryClient.getMutationCache();

      return {
        observed,
        isolated:
          queries !== config.queryCache &&
          mutations !== config.mutationCache &&
          queries !== old.queryClient.getQueryCache() &&
          mutations !== old.queryClient.getMutationCache(),
        previous,
        retained: queryClient.getQueryData(key),
        saved: mutations.getAll().length,
      };
    } finally {
      await Promise.all([old.dispose(), next.dispose()]);
    }
  });
