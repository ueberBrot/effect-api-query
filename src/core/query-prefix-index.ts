import { hashKey } from "@tanstack/query-core";
import type { QueryKey } from "@tanstack/query-core";
import * as EffectArray from "effect/Array";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";

import { generatedViewKeyLimit } from "./key-layout";

type PrimitiveSegment = string | number | boolean;

const isPrimitiveSegment = (
  value: QueryKey[number]
): value is PrimitiveSegment =>
  Predicate.isString(value) ||
  Predicate.isBoolean(value) ||
  (Predicate.isNumber(value) && Number.isFinite(value));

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

export const compileQueryPrefix = (prefix: QueryKey) => {
  const maxLength = generatedViewKeyLimit(prefix);

  if (Number.isFinite(maxLength)) {
    return (key: QueryKey): boolean =>
      key.length <= maxLength && hasFixedQueryPrefix(key, prefix);
  }

  const hash = hashKey(prefix);
  const { length } = prefix;
  const lastIndex = length - 1;
  const last = prefix[lastIndex];
  const first = length > 1 ? prefix[0] : undefined;
  const checkLast = isPrimitiveSegment(last);
  const checkFirst = isPrimitiveSegment(first);

  return (key: QueryKey): boolean => {
    if (key.length < length) {
      return false;
    }

    const keyLast = key[lastIndex];

    if (checkLast && isPrimitiveSegment(keyLast) && keyLast !== last) {
      return false;
    }

    const [keyFirst] = key;

    return (
      (!checkFirst || !isPrimitiveSegment(keyFirst) || keyFirst === first) &&
      hashKey(key.slice(0, length)) === hash
    );
  };
};

const collectSegment = (
  segments: Set<PrimitiveSegment> | undefined,
  segment: QueryKey[number]
): Set<PrimitiveSegment> | undefined =>
  segments !== undefined && isPrimitiveSegment(segment)
    ? segments.add(segment)
    : undefined;

const canMatchSegment = (
  segments: ReadonlySet<PrimitiveSegment> | undefined,
  segment: QueryKey[number]
): boolean =>
  segments === undefined ||
  !isPrimitiveSegment(segment) ||
  segments.has(segment);

export interface QueryPrefixIndexOptions {
  readonly order?: "discovery" | "longest-first";
  readonly duplicateError?: () => Error;
}

interface IndexedPrefix<Value> {
  readonly prefix: QueryKey;
  readonly value: Value;
  readonly maxLength: number;
}

const indexHashedPrefixes = <Value>(
  entries: readonly IndexedPrefix<Value>[],
  options: QueryPrefixIndexOptions
) => {
  interface Bucket {
    readonly length: number;
    readonly values: Map<string, IndexedPrefix<Value>>;
    first: Set<PrimitiveSegment> | undefined;
    last: Set<PrimitiveSegment> | undefined;
  }

  const byLength = new Map<number, Bucket>();
  let minLength = Number.POSITIVE_INFINITY;

  for (const entry of entries) {
    const { prefix } = entry;
    const { length } = prefix;
    let bucket = byLength.get(length);

    if (bucket === undefined) {
      bucket = {
        length,
        values: new Map(),
        first: length > 1 ? new Set() : undefined,
        last: length > 0 ? new Set() : undefined,
      };
      byLength.set(length, bucket);
      minLength = Math.min(minLength, length);
    }

    const hash = hashKey(prefix);

    if (options.duplicateError !== undefined && bucket.values.has(hash)) {
      throw options.duplicateError();
    }

    bucket.values.set(hash, entry);
    bucket.first = collectSegment(bucket.first, prefix[0]);
    bucket.last = collectSegment(bucket.last, prefix[length - 1]);
  }

  const buckets =
    options.order === "discovery"
      ? [...byLength.values()]
      : EffectArray.sort(
          byLength.values(),
          Order.mapInput(
            Order.flip(Order.Number),
            (bucket: Bucket) => bucket.length
          )
        );

  return (key: QueryKey): Value | undefined => {
    if (key.length < minLength) {
      return undefined;
    }

    for (const { length, values, first, last } of buckets) {
      if (
        key.length >= length &&
        canMatchSegment(last, key[length - 1]) &&
        canMatchSegment(first, key[0])
      ) {
        const entry = values.get(hashKey(key.slice(0, length)));

        if (
          entry &&
          (!Number.isFinite(entry.maxLength) ||
            (key.length <= entry.maxLength &&
              hasFixedQueryPrefix(key, entry.prefix)))
        ) {
          return entry.value;
        }
      }
    }

    return undefined;
  };
};

interface PrefixNode<Value> {
  children?: Map<unknown, PrefixNode<Value>>;
  views?: Map<unknown, { readonly value: Value; readonly maxLength: number }>;
}

export const indexQueryPrefixes = <Value>(
  entries: readonly (readonly [QueryKey, Value])[],
  options: QueryPrefixIndexOptions = {}
) => {
  const prefixes = entries.map(([prefix, value]) => ({
    prefix,
    value,
    maxLength: generatedViewKeyLimit(prefix),
  }));

  if (prefixes.some(({ maxLength }) => !Number.isFinite(maxLength))) {
    return indexHashedPrefixes(prefixes, options);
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
