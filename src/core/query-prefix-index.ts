import { hashKey } from "@tanstack/query-core";
import type { QueryKey } from "@tanstack/query-core";
import * as EffectArray from "effect/Array";
import * as Order from "effect/Order";

import { generatedViewKeyLimit } from "./key-layout";

export const hasFixedQueryPrefix = (
  key: QueryKey,
  prefix: QueryKey
): boolean => {
  if (key.length < prefix.length) {
    return false;
  }

  for (let index = 0; index < prefix.length; index += 1) {
    if (key[index] !== prefix[index]) {
      return false;
    }
  }

  return true;
};

/** Stops at the first segment that differs, so it never hashes the rest of an unrelated key. */
export const compileQueryPrefix = (prefix: QueryKey) => {
  const maxLength = generatedViewKeyLimit(prefix);

  if (maxLength !== undefined) {
    return (key: QueryKey): boolean =>
      key.length <= maxLength && hasFixedQueryPrefix(key, prefix);
  }

  const hashes = prefix.map((segment) => hashKey([segment]));

  return (key: QueryKey): boolean =>
    key.length >= hashes.length &&
    hashes.every((hash, index) => hashKey([key[index]]) === hash);
};

export interface QueryPrefixIndexOptions {
  readonly duplicateError?: () => Error;
}

const indexHashedPrefixes = <Value>(
  entries: readonly (readonly [QueryKey, Value])[],
  options: QueryPrefixIndexOptions
) => {
  const byHash = new Map<string, readonly [QueryKey, Value]>();

  for (const entry of entries) {
    const hash = hashKey(entry[0]);

    if (options.duplicateError !== undefined && byHash.has(hash)) {
      throw options.duplicateError();
    }

    byHash.set(hash, entry);
  }

  const longestFirst = EffectArray.sortWith(
    byHash.values(),
    ([prefix]) => prefix.length,
    Order.flip(Order.Number)
  ).map(([prefix, value]) => ({ value, matches: compileQueryPrefix(prefix) }));

  return (key: QueryKey): Value | undefined =>
    longestFirst.find(({ matches }) => matches(key))?.value;
};

interface PrefixNode<Value> {
  children?: Map<unknown, PrefixNode<Value>>;
  views?: Map<unknown, { readonly value: Value; readonly maxLength: number }>;
}

export const indexQueryPrefixes = <Value>(
  entries: readonly (readonly [QueryKey, Value])[],
  options: QueryPrefixIndexOptions = {}
) => {
  const prefixes = entries.map(([prefix, value]) => {
    const maxLength = generatedViewKeyLimit(prefix);

    return maxLength === undefined ? undefined : { prefix, value, maxLength };
  });

  if (!prefixes.every((entry) => entry !== undefined)) {
    return indexHashedPrefixes(entries, options);
  }

  const root: PrefixNode<Value> = {};

  for (const { prefix, value, maxLength } of prefixes) {
    let node = root;

    for (let index = 0; index < prefix.length - 2; index += 1) {
      const segment = prefix[index];
      node.children ??= new Map();
      let child = node.children.get(segment);

      if (child === undefined) {
        child = {};
        node.children.set(segment, child);
      }

      node = child;
    }

    const view = prefix.at(-1);
    node.views ??= new Map();

    if (options.duplicateError !== undefined && node.views.has(view)) {
      throw options.duplicateError();
    }

    node.views.set(view, { value, maxLength });
  }

  return (key: QueryKey): Value | undefined => {
    let node = root;

    for (let index = 0; index < key.length - 1; index += 1) {
      const segment = key[index];

      if (segment === null) {
        const entry = node.views?.get(key[index + 1]);

        return entry !== undefined && key.length <= entry.maxLength
          ? entry.value
          : undefined;
      }

      const child = node.children?.get(segment);

      if (child === undefined) {
        return undefined;
      }

      node = child;
    }

    return undefined;
  };
};
