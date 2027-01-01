import type { QueryFunction } from "@tanstack/query-core";
import * as EffectArray from "effect/Array";

import type { LeafRunners } from "./client-source";
import type {
  RuntimeCallback,
  RuntimeExecution,
  RuntimeMutationFunction,
  RuntimeOptions,
  RuntimeViewConfiguration,
} from "./configure";
import { beginAttempt, markFetched } from "./fetched-policy";
import type { QueryView } from "./inference";
import { markFetchedMetadata } from "./metadata-query";
import { invalidateTargets } from "./mutation-invalidation";
import type { RuntimeInvalidation } from "./mutation-invalidation";
import { assertRawInput } from "./prepared-input";
import type { RunPromiseExit } from "./types";

/** Tracks the attempts that a query owner accepts, and refuses them after it retires. */
export interface LeafOwner {
  readonly track: <Data>(
    attempt: () => Promise<Data>,
    signal?: AbortSignal
  ) => Promise<Data>;
  readonly wrapRunner: (
    runner: RunPromiseExit<unknown>
  ) => RunPromiseExit<unknown>;
}

/** Everything that configuration and ownership add to a generated leaf. */
export interface LeafSettings {
  readonly queries: Readonly<
    Partial<Record<QueryView, RuntimeViewConfiguration>>
  >;
  /** One entry per scope, broadest first, because callbacks compose per scope. */
  readonly mutations: readonly RuntimeViewConfiguration[];
  readonly owner?: LeafOwner | undefined;
}

const once = (next: RuntimeExecution): RuntimeExecution => {
  let called = false;

  return async () => {
    if (called) {
      throw new Error(
        "An execution interceptor may call next only once per attempt"
      );
    }

    called = true;

    return await next();
  };
};

/** After a wait in an interceptor, a cancelled query must run neither the next one nor the request. */
const unlessAborted = (
  run: RuntimeExecution,
  signal: AbortSignal | undefined
): RuntimeExecution =>
  signal === undefined
    ? run
    : async () => {
        if (signal.aborted) {
          throw signal.reason;
        }

        return await run();
      };

const intercept = (
  interceptors: readonly RuntimeCallback[],
  execution: RuntimeOptions,
  execute: RuntimeExecution,
  signal?: AbortSignal
): RuntimeExecution => {
  let run = unlessAborted(execute, signal);

  for (const interceptor of EffectArray.reverse(interceptors)) {
    const next = once(run);
    run = unlessAborted(
      async () => await interceptor({ ...execution, next }),
      signal
    );
  }

  return run;
};

const runAttempt = async (
  attempt: RuntimeExecution,
  owner: LeafOwner | undefined,
  signal?: AbortSignal
) => await (owner === undefined ? attempt() : owner.track(attempt, signal));

/** Reads the signal before an interceptor can wait: only then does an unmount cancel the query. */
export const queryAttempt =
  (
    { queries, owner }: LeafSettings,
    view: QueryView,
    execute: QueryFunction
  ): QueryFunction =>
  async (context) => {
    const { signal } = context;

    beginAttempt(signal);

    const run = intercept(
      queries[view]?.interceptors ?? [],
      { context },
      async () => await execute(context),
      signal
    );

    const accept = view === "metadata" ? markFetchedMetadata : markFetched;

    return await runAttempt(
      async () => accept(context, await run()),
      owner,
      signal
    );
  };

/** Starts the invalidation here, so that callbacks at the call site cannot replace it. */
export const mutationAttempt = (
  { mutations, owner }: LeafSettings,
  hold: LeafRunners["mutation"],
  execute: (
    input: Parameters<RuntimeMutationFunction>[0],
    runner: RunPromiseExit<unknown>
  ) => ReturnType<RuntimeMutationFunction>
): RuntimeMutationFunction => {
  const interceptors = mutations.flatMap((scope) => scope.interceptors ?? []);
  let invalidates: RuntimeInvalidation | undefined;

  for (const scope of mutations) {
    invalidates = scope.invalidates ?? invalidates;
  }

  return async (input, context) => {
    assertRawInput(
      input,
      "Prepared inputs cannot be used as mutation variables"
    );

    return await hold(async (runner) => {
      const run = intercept(interceptors, { input, context }, async () =>
        execute(input, runner)
      );

      return await runAttempt(async () => {
        const data = await run();

        if (context !== undefined && invalidates !== undefined) {
          void invalidateTargets(context.client, invalidates, { data, input });
        }

        return data;
      }, owner);
    });
  };
};
