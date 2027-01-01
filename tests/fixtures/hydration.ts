import type {
  DehydratedState,
  QueryClient,
  QueryClientConfig,
} from "@tanstack/query-core";
import * as Effect from "effect/Effect";

import { dehydrateQueries, hydrateQueries } from "#effect-api-query";
import type { HydrationRegistry } from "#effect-api-query";

import { makeQueryClient } from "./query-cache";

export const makeHydrationClients = Effect.fnUntraced(
  function* makeHydrationClients(config?: QueryClientConfig) {
    return {
      server: yield* makeQueryClient(config),
      browser: yield* makeQueryClient(config),
    };
  }
);

export const parseSnapshot = (json: string) => {
  // oxlint-disable-next-line typescript/no-unsafe-assignment
  const wire: DehydratedState = JSON.parse(json);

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

export const restoreSnapshot = (
  registry: HydrationRegistry,
  browser: QueryClient,
  state: DehydratedState
) =>
  Effect.promise(async () => {
    await hydrateQueries(browser, registry, state);
  });

export const roundTripJson = Effect.fnUntraced(function* roundTripJson(
  registry: HydrationRegistry,
  server: QueryClient,
  browser: QueryClient
) {
  const wire = yield* encodeSnapshot(registry, server);
  yield* restoreSnapshot(registry, browser, wire);

  return wire;
});
