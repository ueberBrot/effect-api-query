import { hashKey } from "@tanstack/query-core";
import type { InvalidateQueryFilters, QueryKey } from "@tanstack/query-core";

import { canonicalize } from "./canonical-key";
import type { InferInput, QueryView, SupportedQueryView } from "./inference";
import { entryKey, viewPrefix } from "./key-layout";
import type { PreparedInput } from "./prepared-input";
import type { JsonValue } from "./types";

/** Native query filters with identity supplied by the generated leaf and view. */
export type QueryFilterOptions = Omit<InvalidateQueryFilters, "queryKey"> & {
  readonly queryKey?: never;
};

export type QueryFilter = InvalidateQueryFilters & {
  readonly queryKey: QueryKey;
};

export const withExactKey = (filter: QueryFilter): QueryFilter => {
  if (filter.exact === true) {
    const { predicate, queryKey } = filter;
    const expected = hashKey(queryKey);
    filter.predicate = (query) =>
      hashKey(query.queryKey) === expected && (predicate?.(query) ?? true);
  }

  return filter;
};

export type BranchQueryFilterOptions = QueryFilterOptions & {
  readonly view?: QueryView;
  readonly input?: never;
};

export type BranchQueryFilter = (
  options?: BranchQueryFilterOptions
) => QueryFilter;

export type StreamedFilterPolicy<Policy> =
  | Policy
  | { readonly [Key in keyof Policy]?: never };

export type LeafQueryFilter<
  Input,
  Inputless extends boolean,
  View extends QueryView,
  Policy extends Partial<Record<QueryView, object>> | undefined = undefined,
> = (
  options?:
    | (QueryFilterOptions & { readonly view?: never; readonly input?: never })
    | {
        [V in View]: QueryFilterOptions &
          (V extends keyof Policy ? Policy[V] : object) & {
            readonly view: V;
            readonly input?: Inputless extends true
              ? never
              : Input | PreparedInput<Input>;
          };
      }[View]
) => QueryFilter;

/** A typed application projection into a partial canonical key payload. */
export type QueryFilterEncoder<Input> = (input: Input) => JsonValue;

/** Builds partial-input filters without running full payload constructors or defaults. */
export const createQueryFilter = <
  Leaf extends { readonly key: () => QueryKey },
  Input = InferInput<Leaf>,
>(
  leaf: Leaf,
  view: SupportedQueryView<NoInfer<Leaf>>,
  encode: QueryFilterEncoder<Input>
): ((input: Input, options?: QueryFilterOptions) => QueryFilter) => {
  const prefix = viewPrefix(leaf, view);

  return (input, options) =>
    withExactKey({
      ...options,
      queryKey: entryKey(prefix, [canonicalize(encode(input))], []),
    });
};
