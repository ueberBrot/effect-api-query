import {
  defaultShouldDehydrateQuery,
  dehydrate,
  hydrate,
} from "@tanstack/query-core";
import type { DehydratedState, QueryClient } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";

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

/**
 * Decodes every query in a snapshot, then hydrates the cache in one step.
 * A decoding failure rejects and leaves the cache unchanged.
 */
export const hydrateQueries = async (
  queryClient: QueryClient,
  registry: HydrationRegistry<never, unknown>,
  state: DehydratedState
): Promise<void> => {
  const queries = await Effect.runPromise(
    registry.decodeQueries(state.queries)
  );

  hydrate(
    queryClient,
    { ...state, queries },
    { defaultOptions: { deserializeData: Function.identity } }
  );
};
