import { MutationCache, QueryCache, QueryClient } from "@tanstack/query-core";
import type { QueryClientConfig } from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";

import type { LeafOwner } from "./attempt";
import { getExecutionCause } from "./declared-error";
import { mapLeaves } from "./leaf-recipe";
import { isQueryCancellation, linkRunner } from "./linked-abort";
import { resolveRuntime } from "./runtime";
import type { RunPromiseExit, RuntimeInput } from "./types";
import type { UtilityNode } from "./utility-node";

class QueryOwnerRetiredError extends Error {
  constructor() {
    super("Query owner is retired");
    this.name = "QueryOwnerRetiredError";
  }
}

interface PendingWork {
  result?: Promise<unknown>;
  rejection?: { readonly error: unknown };
  exitFailure?: Cause.Cause<unknown> | undefined;
}

const drainAcceptedWork = async (accepted: readonly PendingWork[]) => {
  await Promise.allSettled(accepted.map(async ({ result }) => result));

  const failures = new Set<unknown>();

  for (const { rejection } of accepted) {
    if (rejection !== undefined) {
      failures.add(rejection.error);
    }
  }

  const wrappedCauses = new Set(Array.from(failures, getExecutionCause));

  for (const { exitFailure } of accepted) {
    if (exitFailure !== undefined && !wrappedCauses.has(exitFailure)) {
      failures.add(exitFailure);
    }
  }

  return [...failures];
};

const readExitFailure = <A, E>(exit: Exit.Exit<A, E>) =>
  Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
    ? exit.cause
    : undefined;

/** Configures how a wrapped runner behaves when its query owner retires. */
export interface WrapRunnerOptions {
  /**
   * Controls whether executions started through the wrapped runner are
   * interrupted on owner retirement. Defaults to interrupting only when a
   * caller `AbortSignal` is passed.
   */
  readonly interruptOnRetire?: boolean | undefined;
}

/** Registers only resources whose lifetime is explicitly transferred to the owner. */
export interface QueryOwnerSetup extends Omit<
  QueryOwner<never>,
  "resources" | "dispose"
> {
  /**
   * Await each acquisition sequentially within setup.
   * Keep the setup registrar inside the callback; detached acquisitions are unsupported.
   */
  readonly acquire: <A>(
    acquire: () => A | Promise<A>,
    release: (resource: A) => void | Promise<void>
  ) => Promise<A>;
  readonly borrow: <A>(resource: A) => A;
}

/** One isolated cache and its explicitly acquired application resources. */
export interface QueryOwner<A> {
  readonly resources: A;
  readonly queryClient: QueryClient;
  readonly isActive: () => boolean;
  /** Runs a synchronous cache callback only while active. Never capture a replacement cache. */
  readonly commit: (update: (client: QueryClient) => void) => void;
  /**
   * Tracks the complete query function and its local cleanup.
   * Pass the native query signal to classify cancellation.
   */
  readonly runQuery: <T>(
    execute: () => Promise<T>,
    signal: AbortSignal
  ) => Promise<T>;
  /** Accepts one complete application mutation promise, including awaited native callbacks. */
  readonly runMutation: <T>(execute: () => Promise<T>) => Promise<T>;
  /**
   * Tracks utility runner calls. Accepts a `RunPromiseExit` function or an object
   * with a `runPromiseExit` method (such as `ManagedRuntime<R, never>`).
   */
  readonly wrapRunner: <R>(
    runner: RuntimeInput<R>,
    options?: WrapRunnerOptions
  ) => RunPromiseExit<R>;
  /**
   * Binds a generated utility tree, branch, or leaf to this owner so runners,
   * all query views, and mutations are tracked for retirement.
   */
  readonly trackUtils: <Node extends UtilityNode>(node: Node) => Node;
  /** Retires synchronously; repeated calls return the same disposal result. */
  readonly dispose: () => Promise<void>;
}

/**
 * Acquires application resources with failure-safe, reverse-order disposal.
 * Each owner has an independent native QueryClient. Factories remain lifecycle-neutral.
 */
export const acquireQueryOwner = async <A>(
  acquire: (setup: QueryOwnerSetup) => Promise<A>,
  cacheConfig?: QueryClientConfig
): Promise<QueryOwner<A>> => {
  const releases: (() => void | Promise<void>)[] = [];
  const pending = new Set<PendingWork>();
  const retiring = new AbortController();

  const queryClient = new QueryClient({
    ...cacheConfig,
    queryCache: new QueryCache({ ...cacheConfig?.queryCache?.config }),
    mutationCache: new MutationCache({ ...cacheConfig?.mutationCache?.config }),
  });

  let disposal: Promise<void> | undefined;

  const isActive = () => disposal === undefined;

  const assertActive = () => {
    if (!isActive()) {
      throw new QueryOwnerRetiredError();
    }
  };

  const track = async <T>(
    execute: () => Promise<T>,
    signal?: AbortSignal,
    readFailure?: (value: T) => Cause.Cause<unknown> | undefined
  ): Promise<T> => {
    assertActive();
    const work: PendingWork = {};
    pending.add(work);

    const invoke = async () => {
      try {
        const value = await execute();

        if (!isActive()) {
          work.exitFailure = readFailure?.(value);
        }

        return value;
      } catch (error) {
        const refused =
          signal !== undefined && error instanceof QueryOwnerRetiredError;

        const interrupted =
          signal?.aborted === true && isQueryCancellation(error);

        if (!refused && !interrupted) {
          work.rejection = { error };
        }

        throw error;
      }
    };

    try {
      const result = invoke();
      work.result = result;

      return await result;
    } finally {
      pending.delete(work);
    }
  };

  const wrapRunner: QueryOwner<A>["wrapRunner"] = (input, wrapOptions) => {
    const runner = resolveRuntime(input);
    const linked = linkRunner(runner, retiring.signal);
    const interruptOnRetire = wrapOptions?.interruptOnRetire;

    return async (effect, options) => {
      const run =
        (interruptOnRetire ?? options?.signal !== undefined) ? linked : runner;

      return track(
        async () => run(effect, options),
        undefined,
        readExitFailure
      );
    };
  };

  const leafOwner: LeafOwner = { track, wrapRunner };

  function trackUtils<Node extends UtilityNode>(node: Node): Node;
  function trackUtils(node: UtilityNode): UtilityNode {
    return mapLeaves(node, (recipe) => {
      if (recipe.owner !== undefined && recipe.owner !== leafOwner) {
        throw new Error(
          "Utility node is already tracked by another query owner"
        );
      }

      return recipe.owner === leafOwner
        ? recipe
        : { ...recipe, owner: leafOwner };
    });
  }

  const retire = async (accepted: readonly PendingWork[]) => {
    const draining = drainAcceptedWork(accepted);
    const failures: unknown[] = [];
    retiring.abort();

    try {
      await queryClient.cancelQueries();
    } catch (error) {
      failures.push(error);
    }

    failures.push(...(await draining));

    try {
      queryClient.clear();
    } catch (error) {
      failures.push(error);
    }

    for (
      let release = releases.pop();
      release !== undefined;
      release = releases.pop()
    ) {
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop
        await release();
      } catch (error) {
        failures.push(error);
      }
    }

    if (failures.length > 0) {
      throw new AggregateError(failures, "Query owner disposal failed");
    }
  };

  // oxlint-disable-next-line typescript/promise-function-async
  const dispose = () => {
    disposal ??= Promise.resolve([...pending]).then(retire);

    return disposal;
  };

  const lifecycle: Omit<QueryOwner<A>, "resources" | "dispose"> = {
    queryClient,
    isActive,
    commit: (update) => {
      if (isActive()) {
        update(queryClient);
      }
    },
    runMutation: track,
    runQuery: track,
    wrapRunner,
    trackUtils,
  };

  try {
    const resources = await acquire({
      ...lifecycle,
      acquire: async (start, release) => {
        assertActive();
        const resource = await start();
        releases.push(async () => release(resource));

        return resource;
      },
      borrow: (resource) => resource,
    });

    return { ...lifecycle, resources, dispose };
  } catch (error) {
    try {
      await dispose();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Query owner acquisition and cleanup failed",
        { cause: cleanupError }
      );
    }

    throw error;
  }
};
