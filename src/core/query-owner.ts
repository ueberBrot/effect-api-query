import {
  CancelledError,
  MutationCache,
  QueryCache,
  QueryClient,
} from "@tanstack/query-core";
import type {
  QueryClientConfig,
  QueryFunctionContext,
} from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";

import { configureMutation, configureQuery, isCallback } from "./configure";
import type { RuntimeOptions } from "./configure";
import { getExecutionCause } from "./declared-error";
import {
  hasLeafViews,
  materializeLeaf,
  queryBuilders,
  readLeafRecipe,
} from "./leaf-recipe";
import type { GeneratedLeaf, LeafOwner } from "./leaf-recipe";
import { linkRunner } from "./linked-abort";
import { resolveRuntime } from "./runtime";
import type { RunPromiseExit, RuntimeInput } from "./types";
import { isUtilityNode, mapUtilityChildren } from "./utility-node";
import type { RuntimeUtilityNode, UtilityNode } from "./utility-node";

class QueryOwnerRetiredError extends Error {
  constructor() {
    super("Query owner is retired");
    this.name = "QueryOwnerRetiredError";
  }
}

const trackedOwners = new WeakMap<UtilityNode, symbol>();

interface PendingWork {
  readonly result: Promise<unknown>;
  cancelled: boolean;
  exitFailure?: Cause.Cause<unknown> | undefined;
}

const drainAcceptedWork = async (
  accepted: readonly PendingWork[]
): Promise<unknown[]> => {
  const settled = await Promise.allSettled(
    accepted.map(async ({ result }) => result)
  );

  const failures = new Set<unknown>();
  const wrappedCauses = new Set<Cause.Cause<unknown>>();

  for (const [index, work] of accepted.entries()) {
    const outcome = settled[index];

    if (outcome?.status === "rejected" && !work.cancelled) {
      failures.add(outcome.reason);
      const cause = getExecutionCause(outcome.reason);

      if (cause !== undefined) {
        wrappedCauses.add(cause);
      }
    }
  }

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
  const ownerToken = Symbol("QueryOwner");
  const releases: (() => void | Promise<void>)[] = [];
  const pending = new Set<PendingWork>();
  const retiring = new AbortController();

  const queryClient = new QueryClient({
    ...cacheConfig,
    queryCache: new QueryCache({ ...cacheConfig?.queryCache?.config }),
    mutationCache: new MutationCache({ ...cacheConfig?.mutationCache?.config }),
  });

  let active = true;
  let disposal: Promise<void> | undefined;

  const assertActive = () => {
    if (!active) {
      throw new QueryOwnerRetiredError();
    }
  };

  const track = async <T>(
    execute: () => Promise<T>,
    signal?: AbortSignal,
    readFailure?: (value: T) => Cause.Cause<unknown> | undefined
  ): Promise<T> => {
    assertActive();
    let complete!: (value: T | PromiseLike<T>) => void;
    // oxlint-disable-next-line anti-slop/no-unknown-parameters
    let fail!: (error: unknown) => void;

    // oxlint-disable-next-line promise/avoid-new
    const result = new Promise<T>((resolve, reject) => {
      complete = resolve;
      fail = reject;
    });

    const work: PendingWork = { result, cancelled: false };
    pending.add(work);
    void (async () => {
      try {
        const value = await execute();

        if (!active) {
          work.exitFailure = readFailure?.(value);
        }

        complete(value);
      } catch (error) {
        const cause = getExecutionCause(error);

        const refused =
          signal !== undefined && error instanceof QueryOwnerRetiredError;

        const interrupted =
          signal?.aborted === true &&
          (error instanceof CancelledError ||
            (error instanceof Error && error.name === "AbortError") ||
            (cause !== undefined && Cause.hasInterruptsOnly(cause)));

        work.cancelled = refused || interrupted;
        fail(error);
      }
    })();

    try {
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

  const trackQuery = async <Data>({
    context,
    next,
  }: {
    readonly context: QueryFunctionContext;
    readonly next: () => Promise<Data>;
  }) => await track(next, context.signal);

  const trackMutation = async <Data>({
    next,
  }: {
    readonly next: () => Promise<Data>;
  }) => await track(next);

  const wrapExecution = (leaf: GeneratedLeaf): GeneratedLeaf => {
    const tracked = { ...leaf };
    const { call } = leaf;

    if (isCallback(call)) {
      tracked["call"] = async (options?: RuntimeOptions) => {
        assertActive();

        return await call(options);
      };
    }

    for (const { view, name, builder } of queryBuilders(leaf)) {
      tracked[name] = configureQuery(builder, view, {
        interceptors: [trackQuery],
      });
    }

    const { mutationOptions } = leaf;

    if (mutationOptions !== undefined) {
      tracked.mutationOptions = configureMutation(mutationOptions, {
        interceptors: [trackMutation],
      });
    }

    return tracked;
  };

  const leafOwner: LeafOwner = { token: ownerToken, wrapRunner, wrapExecution };

  const isAlreadyTracked = (token: symbol | undefined) => {
    if (token !== undefined && token !== ownerToken) {
      throw new Error("Utility node is already tracked by another query owner");
    }

    return token !== undefined;
  };

  const trackNode = (node: RuntimeUtilityNode): RuntimeUtilityNode => {
    if (isAlreadyTracked(trackedOwners.get(node))) {
      return node;
    }

    const recipe = readLeafRecipe(node);

    if (recipe !== undefined) {
      return isAlreadyTracked(recipe.owner?.token)
        ? node
        : materializeLeaf({ ...recipe, owner: leafOwner });
    }

    const tracked = mapUtilityChildren(node, trackNode, (slot) =>
      isAlreadyTracked(slot.ownerToken)
        ? slot
        : { materialize: () => trackNode(slot.materialize()), ownerToken }
    );

    if (tracked === undefined) {
      if (!hasLeafViews(node)) {
        return node;
      }

      throw new TypeError("Expected a generated utility leaf");
    }

    if (tracked !== node) {
      trackedOwners.set(tracked, ownerToken);
    }

    return tracked;
  };

  function trackUtils<Node extends UtilityNode>(node: Node): Node;
  function trackUtils(node: UtilityNode): UtilityNode {
    if (!isUtilityNode(node)) {
      throw new TypeError("Expected a generated utility tree, branch, or leaf");
    }

    return trackNode(node);
  }

  const retire = async () => {
    active = false;
    const draining = drainAcceptedWork([...pending]);
    await Promise.resolve();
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
    disposal ??= retire();

    return disposal;
  };

  const lifecycle: Omit<QueryOwner<A>, "resources" | "dispose"> = {
    queryClient,
    isActive: () => active,
    commit: (update) => {
      if (active) {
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
