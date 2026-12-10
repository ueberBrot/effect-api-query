import { dehydrate, hydrate } from "@tanstack/query-core";
import type { QueryClient } from "@tanstack/query-core";
import { Effect } from "effect";

import type { HydrationRegistry } from "#effect-api-query";

export const parseSnapshot = (json: string) => {
  // oxlint-disable-next-line typescript/no-unsafe-assignment
  const wire: ReturnType<typeof dehydrate> = JSON.parse(json);
  return wire;
};

export const roundTripJson = Effect.fnUntraced(function* roundTripJson(
  registry: HydrationRegistry,
  server: QueryClient,
  browser: QueryClient
) {
  const snapshot = dehydrate(server, {
    shouldDehydrateMutation: () => false,
    shouldDehydrateQuery: (query) =>
      query.state.status === "success" && registry.matches(query.queryKey),
  });
  const encoded = yield* registry.encodeQueries(snapshot.queries);
  const json = JSON.stringify({ ...snapshot, queries: encoded });
  const wire = parseSnapshot(json);
  const decoded = yield* registry.decodeQueries(wire.queries);
  hydrate(browser, { ...wire, queries: decoded });
});
