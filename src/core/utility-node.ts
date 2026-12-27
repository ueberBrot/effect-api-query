import type { QueryKey } from "@tanstack/query-core";
import * as Predicate from "effect/Predicate";

import type { RuntimeOptions } from "./configure";

export interface UtilityNode {
  readonly key: () => QueryKey;
}

export type RuntimeUtilityNode = RuntimeOptions & UtilityNode;

export const isUtilityNode = (
  value: RuntimeUtilityNode[string]
): value is RuntimeUtilityNode =>
  Predicate.hasProperty(value, "key") && Predicate.isFunction(value.key);
