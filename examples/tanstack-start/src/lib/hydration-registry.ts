import { exampleHttpApi, exampleRpcGroup } from "@effect-api-query/contracts";
import type { DehydratedState } from "@tanstack/react-query";
import { createContractHydrationRegistry } from "@ueberbrot/effect-api-query";
import { createHydrationRegistry } from "@ueberbrot/effect-api-query/advanced";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import type { StartKeyPrefix } from "./application.ts";

const paths = { "users.page": { infinite: { pageParam: Schema.Int } } };

export const makeHydrationRegistry = (keyPrefix: StartKeyPrefix) =>
  createHydrationRegistry([
    createContractHydrationRegistry(exampleRpcGroup, { keyPrefix, paths }),
    createContractHydrationRegistry(exampleHttpApi, { keyPrefix, paths }),
  ]);

const isDehydratedState = (value: unknown): value is DehydratedState =>
  Predicate.hasProperty(value, "queries") &&
  Array.isArray(value.queries) &&
  Predicate.hasProperty(value, "mutations") &&
  Array.isArray(value.mutations);

export const parseSnapshot = (json: string): DehydratedState => {
  const state: unknown = JSON.parse(json);

  if (!isDehydratedState(state)) {
    throw new TypeError("The router snapshot is not a dehydrated state");
  }

  return state;
};
