import {
  defaultShouldDehydrateQuery,
  dehydrate,
  hydrate,
} from "@tanstack/query-core";
import type { DehydratedState, QueryClient } from "@tanstack/query-core";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Function from "effect/Function";
import * as Result from "effect/Result";
import { MixedScheduler } from "effect/Scheduler";

import type { HydrationRegistry } from "./hydration";

/**
 * Dehydrates the successful, settled queries that the registry recognizes and encodes their data.
 * Mutations, failed queries, and unregistered queries stay out of the snapshot.
 */
export const dehydrateQueries = async (
  queryClient: QueryClient,
  registry: HydrationRegistry<unknown>
): Promise<DehydratedState> => {
  const snapshot = dehydrate(queryClient, {
    serializeData: Function.identity,
    shouldDehydrateMutation: () => false,
    shouldDehydrateQuery: (query) =>
      defaultShouldDehydrateQuery(query) &&
      query.state.fetchStatus === "idle" &&
      query.state.fetchFailureReason === null &&
      registry.matches(query.queryKey),
  });

  const queries = await Effect.runPromise(
    registry.encodeQueries(snapshot.queries)
  );

  return { ...snapshot, queries };
};

/** A registry that can decode a snapshot without services. */
export type DecodingRegistry = HydrationRegistry<never, unknown>;

/** Settled when every codec is synchronous, so that a render can use the data at once. */
export type SnapshotDecoding =
  | Result.Result<DehydratedState, unknown>
  | Promise<DehydratedState>;

const decodeSnapshot = (
  registry: DecodingRegistry,
  state: DehydratedState
): SnapshotDecoding => {
  const fiber = Effect.runFork(
    Effect.map(registry.decodeQueries(state.queries), (queries) => ({
      ...state,
      queries,
    })),
    { scheduler: new MixedScheduler("sync") }
  );

  fiber.currentDispatcher.flush();
  const exit = fiber.pollUnsafe();

  if (exit === undefined) {
    return Effect.runPromise(Fiber.join(fiber));
  }

  return exit._tag === "Success"
    ? Result.succeed(exit.value)
    : Result.fail(Cause.squash(exit.cause));
};

const decodings = new WeakMap<
  DecodingRegistry,
  WeakMap<DehydratedState, SnapshotDecoding>
>();

/** Decodes a snapshot once per registry, because React can render it many times. */
export const readSnapshotDecoding = (
  registry: DecodingRegistry,
  state: DehydratedState
): SnapshotDecoding => {
  const known =
    decodings.get(registry) ?? new WeakMap<DehydratedState, SnapshotDecoding>();

  decodings.set(registry, known);
  const decoding = known.get(state) ?? decodeSnapshot(registry, state);
  known.set(state, decoding);

  return decoding;
};

/** Hydrates data that is already decoded. */
export const decodedHydration = {
  defaultOptions: { deserializeData: Function.identity },
};

/**
 * Decodes every query in a snapshot, then hydrates the cache in one step.
 * A decoding failure rejects and leaves the cache unchanged.
 */
export const hydrateQueries = async (
  queryClient: QueryClient,
  registry: DecodingRegistry,
  state: DehydratedState
): Promise<void> => {
  const queries = await Effect.runPromise(
    registry.decodeQueries(state.queries)
  );

  hydrate(queryClient, { ...state, queries }, decodedHydration);
};
