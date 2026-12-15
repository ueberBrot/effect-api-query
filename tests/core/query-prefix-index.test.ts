import { describe, expect, it } from "@effect/vitest";
import { hashKey } from "@tanstack/query-core";
import type { QueryKey } from "@tanstack/query-core";
import * as Schema from "effect/Schema";

import {
  branchKey,
  httpKeyNamespace,
  rpcKeyNamespace,
  utilityOperationKey,
  utilityRootKey,
  viewKey,
} from "#effect-api-query/core/key-layout";
import {
  compileQueryPrefix,
  indexQueryPrefixes,
} from "#effect-api-query/core/query-prefix-index";

const GeneratedView = Schema.Struct({
  keyPrefix: Schema.Literals(["first", "second"]),
  adapter: Schema.Literals(["rpc", "http"]),
  path: Schema.NonEmptyArray(Schema.Literals(["users", "read"])).check(
    Schema.isMaxLength(2)
  ),
  view: Schema.Literals(["query", "metadata", "infinite", "live", "streamed"]),
});

const Segment = Schema.Union([
  Schema.Literals(["users", "1", 1, true]),
  Schema.Null,
  Schema.Struct({ id: Schema.Literals([1, 2]) }),
]);

const CustomPrefix = Schema.NonEmptyArray(Segment).check(Schema.isMaxLength(3));
const AnyPrefix = Schema.Union([GeneratedView, CustomPrefix]);

const Lookup = {
  other: AnyPrefix,
  position: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
  slots: Schema.Array(Segment).check(Schema.isMaxLength(3)),
};

const trailingSlots = {
  query: 1,
  metadata: 1,
  infinite: 1,
  live: 2,
  streamed: 2,
};

interface Entry {
  readonly prefix: QueryKey;
  readonly maxLength: number;
}

const isGeneratedView = Schema.is(GeneratedView);

const toEntry = (generated: typeof AnyPrefix.Type): Entry => {
  if (!isGeneratedView(generated)) {
    return { prefix: generated, maxLength: Number.POSITIVE_INFINITY };
  }

  const { keyPrefix, adapter, path, view } = generated;

  const root = utilityRootKey(
    [keyPrefix],
    adapter === "rpc" ? rpcKeyNamespace : httpKeyNamespace("api")
  );

  const prefix = viewKey(utilityOperationKey(branchKey(root, path), []), view);

  return { prefix, maxLength: prefix.length + trailingSlots[view] };
};

const matches = ({ prefix, maxLength }: Entry, key: QueryKey): boolean =>
  key.length >= prefix.length &&
  key.length <= maxLength &&
  hashKey(key.slice(0, prefix.length)) === hashKey(prefix);

const longestMatch = (entries: readonly Entry[], key: QueryKey) => {
  let longest: Entry | undefined;

  for (const entry of entries) {
    if (
      matches(entry, key) &&
      entry.prefix.length >= (longest?.prefix.length ?? 0)
    ) {
      longest = entry;
    }
  }

  return longest;
};

const expectLinearSearchResult = (
  prefixes: readonly (typeof AnyPrefix.Type)[],
  lookup: {
    readonly other: typeof AnyPrefix.Type;
    readonly position: number;
    readonly slots: readonly (typeof Segment.Type)[];
  }
) => {
  const entries = prefixes.map(toEntry);
  const indexed = entries.map((entry) => [entry.prefix, entry] as const);
  const { prefix } = entries[lookup.position] ?? toEntry(lookup.other);
  const key = [...prefix, ...lookup.slots];
  const expected = longestMatch(entries, key);

  expect({
    longestFirst: indexQueryPrefixes(indexed)(key),
    discoveryFound:
      indexQueryPrefixes(indexed, { order: "discovery" })(key) !== undefined,
    compiled: entries.map((entry) => compileQueryPrefix(entry.prefix)(key)),
  }).toStrictEqual({
    longestFirst: expected,
    discoveryFound: expected !== undefined,
    compiled: entries.map((entry) => matches(entry, key)),
  });
};

describe(indexQueryPrefixes, () => {
  it.prop(
    "finds the same generated view as a linear search",
    {
      prefixes: Schema.NonEmptyArray(GeneratedView).check(
        Schema.isMaxLength(5)
      ),
      ...Lookup,
    },
    ({ prefixes, ...lookup }) => {
      expectLinearSearchResult(prefixes, lookup);
    }
  );

  it.prop(
    "finds the longest matching entry like a linear search when nested custom and generated prefixes are mixed",
    {
      custom: CustomPrefix,
      nested: Segment,
      prefixes: Schema.Array(AnyPrefix).check(Schema.isMaxLength(3)),
      ...Lookup,
    },
    ({ custom, nested, prefixes, ...lookup }) => {
      expectLinearSearchResult(
        [custom, [...custom, nested], ...prefixes],
        lookup
      );
    }
  );
});
