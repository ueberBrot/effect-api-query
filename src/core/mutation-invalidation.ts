import type { InvalidateQueryFilters, QueryClient } from "@tanstack/query-core";
import * as Predicate from "effect/Predicate";

import { isCallback } from "./configure";
import type { RuntimeMutationBuilder, RuntimeOptions } from "./configure";
import { isUtilityNode } from "./utility-node";
import type { UtilityNode } from "./utility-node";

/** Queries to invalidate: a generated tree, branch, or leaf, or native filters. */
export type InvalidationTarget =
  | (UtilityNode & { readonly queryFilter: () => InvalidateQueryFilters })
  | InvalidateQueryFilters;

/** The result and the input of a successful mutation. */
export interface MutationSuccess<Data, Input> {
  readonly data: Data;
  readonly input: Input;
}

/** Chooses the targets after each success. */
export type InvalidationChooser<Data, Input> = (
  result: MutationSuccess<Data, Input>
) => readonly InvalidationTarget[];

/** A fixed list of targets, or a function that chooses them. */
export type MutationInvalidation<Data, Input> =
  | readonly InvalidationTarget[]
  | InvalidationChooser<Data, Input>;

export type RuntimeInvalidation = MutationInvalidation<unknown, unknown>;

/** Filters without a known property match every query, so a leaf without queries is rejected. */
const isTarget = (value: RuntimeOptions[string]): value is InvalidationTarget =>
  Predicate.isObject(value) &&
  (!isUtilityNode(value) || Predicate.hasProperty(value, "queryFilter"));

const toFilters = (target: InvalidationTarget): InvalidateQueryFilters => {
  if (!isTarget(target)) {
    throw new TypeError(
      "invalidates accepts utility trees, branches, leaves, and query filters"
    );
  }

  return "queryFilter" in target ? target.queryFilter() : target;
};

const isTargetFunction = (
  value: RuntimeOptions[string]
): value is InvalidationChooser<unknown, unknown> => isCallback(value);

export const snapshotInvalidation = (
  invalidates: RuntimeOptions[string]
): RuntimeInvalidation => {
  if (isTargetFunction(invalidates)) {
    return invalidates;
  }

  if (!Array.isArray(invalidates)) {
    throw new TypeError("invalidates must be an array or a function");
  }

  return Object.freeze(invalidates.map(toFilters));
};

const invalidateTargets = async (
  client: QueryClient,
  invalidates: RuntimeInvalidation,
  result: MutationSuccess<unknown, unknown>
) => {
  const targets = isTargetFunction(invalidates)
    ? invalidates(result)
    : invalidates;

  await Promise.all(
    targets.map(async (target) => {
      await client.invalidateQueries(toFilters(target));
    })
  );
};

/**
 * Starts the invalidation in the mutation function, so that callbacks at the call site cannot
 * replace it. The mutation does not wait for the refetches, because a live query never ends. A
 * failure becomes an unhandled rejection: rejecting here would retry a write that succeeded.
 */
export const configureInvalidation =
  (
    builder: RuntimeMutationBuilder,
    invalidates: RuntimeInvalidation
  ): RuntimeMutationBuilder =>
  (options) => {
    const built = builder(options);

    return {
      ...built,
      mutationFn: async (input, context) => {
        const data = await built.mutationFn(input, context);

        if (context !== undefined) {
          void invalidateTargets(context.client, invalidates, { data, input });
        }

        return data;
      },
    };
  };
