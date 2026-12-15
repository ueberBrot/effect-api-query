import type { dehydrate, QueryClient } from "@tanstack/query-core";
import * as Effect from "effect/Effect";

import { dehydrateQueries, hydrateQueries } from "#effect-api-query";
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
  const snapshot = yield* Effect.promise(
    async () => await dehydrateQueries(server, registry)
  );

  const wire = parseSnapshot(JSON.stringify(snapshot));
  yield* Effect.promise(async () => {
    await hydrateQueries(browser, registry, wire);
  });
});
