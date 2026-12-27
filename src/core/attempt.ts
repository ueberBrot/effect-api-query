import type { QueryFunction } from "@tanstack/query-core";
import * as EffectArray from "effect/Array";

import type {
  RuntimeCallback,
  RuntimeExecution,
  RuntimeMutationFunction,
  RuntimeOptions,
  RuntimeViewConfiguration,
} from "./configure";
import { markFetched } from "./decoded-sharing";
import type { QueryView } from "./inference";
import { markFetchedMetadata } from "./metadata-query";
import { invalidateTargets } from "./mutation-invalidation";
import type { RuntimeInvalidation } from "./mutation-invalidation";
import type { RunPromiseExit } from "./types";

/** Tracks the attempts that a query owner accepts, and refuses them after it retires. */
export interface LeafOwner {
  readonly assertActive: () => void;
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

const intercept = (
  interceptors: readonly RuntimeCallback[],
  execution: RuntimeOptions,
  execute: RuntimeExecution
): RuntimeExecution => {
  let run = execute;

  for (const interceptor of EffectArray.reverse(interceptors)) {
    const next = once(run);
    run = async () => await interceptor({ ...execution, next });
  }

  return run;
};

const runAttempt = async (
  attempt: RuntimeExecution,
  owner: LeafOwner | undefined,
  signal?: AbortSignal
) => await (owner === undefined ? attempt() : owner.track(attempt, signal));

/**
 * Query Core cancels on unmount only when the attempt has read the signal, so it is read before an
 * interceptor can wait. After the wait, a cancelled attempt must not touch the query again.
 */
export const queryAttempt =
  (
    { queries, owner }: LeafSettings,
    view: QueryView,
    execute: QueryFunction
  ): QueryFunction =>
  async (context) => {
    const { signal } = context;

    const run = intercept(
      queries[view]?.interceptors ?? [],
      { context },
      async () => {
        signal.throwIfAborted();

        return await execute(context);
      }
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
  execute: RuntimeMutationFunction
): RuntimeMutationFunction => {
  const interceptors = mutations.flatMap((scope) => scope.interceptors ?? []);
  let invalidates: RuntimeInvalidation | undefined;

  for (const scope of mutations) {
    invalidates = scope.invalidates ?? invalidates;
  }

  return async (input, context) => {
    const run = intercept(interceptors, { input, context }, async () =>
      execute(input)
    );

    return await runAttempt(async () => {
      const data = await run();

      if (context !== undefined && invalidates !== undefined) {
        void invalidateTargets(context.client, invalidates, { data, input });
      }

      return data;
    }, owner);
  };
};
