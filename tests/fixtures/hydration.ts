import { dehydrate, hydrate } from "@tanstack/query-core";
import type {
  DehydratedState,
  QueryClient,
  QueryClientConfig,
} from "@tanstack/query-core";
import * as Effect from "effect/Effect";

import { dehydrateQueries, hydrateQueries } from "#effect-api-query";
import type {
  HydrationCodecError,
  HydrationCodec,
  HydrationRegistry,
} from "#effect-api-query";
import { hydrationCallbacks } from "#effect-api-query/advanced";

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

export const roundTripCallbacks = <A, I>(
  codec: HydrationCodec<A, I>,
  server: QueryClient,
  browser: QueryClient
) => {
  const { serializeData, deserializeData } = hydrationCallbacks(codec);

  const snapshot = dehydrate(server, {
    shouldDehydrateMutation: () => false,
    shouldDehydrateQuery: (query) =>
      query.state.status === "success" && codec.matches(query.queryKey),
    serializeData,
  });

  const wire = parseSnapshot(JSON.stringify(snapshot));
  hydrate(browser, wire, { defaultOptions: { deserializeData } });

  return wire;
};

export const registrationFailure = (error: HydrationCodecError) =>
  error.code === "UnencodableSchema"
    ? {
        outcome: error.code,
        identifiesRegistry: /registr(?:y|ies|ation)/iu.test(error.message),
      }
    : { outcome: error.code };
