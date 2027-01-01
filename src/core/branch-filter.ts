import type { QueryKey } from "@tanstack/query-core";
import * as Predicate from "effect/Predicate";

import type { QueryView } from "./inference";
import { viewKey } from "./key-layout";
import { withExactKey } from "./query-filter";
import type {
  BranchQueryFilter,
  BranchQueryFilterOptions,
} from "./query-filter";
import { hasFixedQueryPrefix, indexQueryPrefixes } from "./query-prefix-index";

export interface FilterPath {
  readonly key: QueryKey;
  readonly views: readonly QueryView[];
}

type KeyMatcher = (key: QueryKey) => boolean | undefined;

export const createBranchFilter = (
  queryKey: QueryKey,
  paths: readonly FilterPath[]
): BranchQueryFilter => {
  let matchers: Map<QueryView, KeyMatcher> | undefined;

  const matcherFor = (view: QueryView): KeyMatcher => {
    matchers ??= new Map();
    const existing = matchers.get(view);

    if (existing !== undefined) {
      return existing;
    }

    const matcher = indexQueryPrefixes(
      paths.flatMap((path) =>
        path.views.includes(view)
          ? [[viewKey(path.key, view), true] as const]
          : []
      )
    );

    matchers.set(view, matcher);

    return matcher;
  };

  return ({ view, predicate, ...options }: BranchQueryFilterOptions = {}) => {
    if (
      Predicate.hasProperty(options, "input") &&
      options.input !== undefined
    ) {
      throw new TypeError("queryFilter input requires a leaf");
    }

    const matches =
      view === undefined
        ? (key: QueryKey) => hasFixedQueryPrefix(key, queryKey)
        : matcherFor(view);

    return withExactKey({
      ...options,
      queryKey,
      predicate: (query) =>
        matches(query.queryKey) === true && (predicate?.(query) ?? true),
    });
  };
};
