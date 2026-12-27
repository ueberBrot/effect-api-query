import type {
  MutationFunctionContext,
  QueryFunction,
  SkipToken,
} from "@tanstack/query-core";
import * as EffectArray from "effect/Array";
import * as Predicate from "effect/Predicate";

import type { RuntimeInvalidation } from "./mutation-invalidation";

/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns */
export type RuntimeOptions = Record<string, unknown>;

export type RuntimeQueryFunction = QueryFunction;

export type RuntimeMutationFunction = (
  input: unknown,
  context?: MutationFunctionContext
) => Promise<unknown>;

export type RuntimeQueryBuilder = (
  options?: RuntimeOptions
) => RuntimeOptions & { readonly queryFn: RuntimeQueryFunction | SkipToken };

export type RuntimeExecution = () => Promise<unknown>;

export type RuntimeCallback = (...args: unknown[]) => unknown;
/* oxlint-enable anti-slop/no-unsafe-dictionary-type, anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns */

export const isCallback = (value: unknown): value is RuntimeCallback =>
  Predicate.isFunction(value);

export interface RuntimeViewConfiguration {
  readonly policy?: RuntimeOptions | undefined;
  readonly interceptors?: readonly RuntimeCallback[] | undefined;
  readonly callbacks?: "replace" | "compose" | undefined;
  readonly invalidates?: RuntimeInvalidation | undefined;
}

export const mergeMutationOptions = (
  mutations: readonly RuntimeViewConfiguration[],
  local: RuntimeOptions = {}
): RuntimeOptions => {
  let options = { ...local };

  for (const { policy = {}, callbacks } of EffectArray.reverse(mutations)) {
    const merged = { ...policy, ...options };

    if (callbacks === "compose") {
      for (const name of ["onSuccess", "onError", "onSettled"] as const) {
        const before = policy[name];
        const after = options[name];
        const removed = after === undefined && Object.hasOwn(options, name);

        if (isCallback(before) && !removed) {
          merged[name] = async (...args: unknown[]) => {
            await before(...args);

            if (isCallback(after)) {
              await after(...args);
            }
          };
        }
      }
    }

    options = merged;
  }

  return options;
};
