import type { dehydrate, QueryClient } from "@tanstack/query-core";
import * as Effect from "effect/Effect";

import { dehydrateQueries, hydrateQueries } from "#effect-api-query";
import type { HydrationRegistry } from "#effect-api-query";

export const parseSnapshot = (json: string) => {
  // oxlint-disable-next-line typescript/no-unsafe-assignment
  const wire: ReturnType<typeof dehydrate> = JSON.parse(json);

  return wire;
};

export const encodeSnapshot = Effect.fnUntraced(function* encodeSnapshot(
  registry: HydrationRegistry,
  server: QueryClient
) {
  const snapshot = yield* Effect.promise(
    async () => await dehydrateQueries(server, registry)
  );

  return parseSnapshot(JSON.stringify(snapshot));
});

export const roundTripJson = Effect.fnUntraced(function* roundTripJson(
  registry: HydrationRegistry,
  server: QueryClient,
  browser: QueryClient
) {
  const wire = yield* encodeSnapshot(registry, server);
  yield* Effect.promise(async () => {
    await hydrateQueries(browser, registry, wire);
  });
});
