---
title: Share Decoded Values
description: Keep references to decoded values that did not change between fetches.
---

When a refetch returns equal data, the cache keeps the old references. A component that selects an unchanged value does not render again. TanStack Query does this for plain JSON values. Generated options also do it for decoded values such as `Date`, `Map`, `Option`, and `Schema.Class` instances. This is on by default:

```ts
const options = rpc.users.get.queryOptions({ input: { id: 7 } });

const before = await queryClient.query(options);
await queryClient.query(options);
const after = queryClient.getQueryData(options.queryKey);
// before === after when the second response is equal
```

If one record changes, the cache replaces that record and the containers around it. Arrays compare by position, so a record that moves to another index gets a new reference.

If `response.row` is a key in `response.prices`, the cache preserves that link. After a refetch, `prices.has(row)` still distinguishes that row from a copy with identical fields.

## Know what is compared

The cache keeps an old value only if the new one has the same class and the same content:

| Value | Equal when |
| --- | --- |
| Plain objects, arrays, `Schema.Class` instances | All own properties are equal |
| `Date`, `URL` | The timestamp or the address is equal |
| `Uint8Array` | Both views have at most 64 KiB, both buffers are attached, and the visible bytes match |
| `Map`, `Set` | The entries are equal and in the same order |
| `DateTime`, `Duration`, `BigDecimal` | The value, the name of the time zone, and the scale are equal |
| `Option`, `Result`, and other values that implement Effect's `Equal` | All own properties are equal and `Equal.equals` returns true |

The cache takes a new array or record as is if it defines a getter or setter. It never calls that accessor. If only the old `status` has a getter, the cache can still reuse `data`. The cache treats `constructor` and `__proto__` as data fields.

Extra properties prevent reuse of `Date`, `URL`, `Uint8Array`, `Map`, `Set`, `DateTime`, `Duration`, and `BigDecimal` values. This includes symbols and non-enumerable fields. Frozen `BigDecimal` values work because the cache compares the coefficient and scale without changing them.

Above 64 KiB, the cache takes the new byte view to avoid listing one key per byte. If a server revision covers every field, you can [compare revisions](#use-your-own-comparison) instead.

The cache compares up to 500 levels below the root, then takes the new branch. For cycles or large byte views, it can keep the whole response to preserve links. Store links in data fields, map entries, or set members. Getters and private fields can hide them.

The cache replaces every other value, because the comparison cannot see all of its state. Examples are `HashMap`, `HashSet`, `URLSearchParams`, `Headers`, `Redacted`, subclasses of `Date` or `Map`, and other classes that neither come from `Schema.Class` nor implement `Equal`. It also cannot see [private fields](#compare-private-fields) of a `Schema.Class`.

Metadata views compare their `data`, `status`, and `headers` in the same way.

A `liveOptions` query compares each value with the one before it. It keeps the cached value when its stream starts again, so it also compares values across runs.

## Turn it off

Set `structuralSharing: false` on one call, on a leaf or branch with `configureUtils`, or in the QueryClient defaults:

```ts
const plainQueryClient = new QueryClient({
  defaultOptions: { queries: { structuralSharing: false } },
});
```

An option on the call wins over `configureUtils`, and `configureUtils` wins over the QueryClient defaults. The QueryClient default applies only to objects and arrays that a query fetches. For `select` results, `setQueryData`, and plain strings or numbers, set the option on the call or with `configureUtils`.

If a `persister` calls `setQueryData` with the fetched object and key, pass it to `queryOptions`, `metadataOptions`, `infiniteOptions`, or `configureUtils`. Pass `getNextPageParam` to `infiniteOptions`. This reserves the QueryClient's sharing function for the completed fetch. If you add either callback later or through QueryClient defaults, the manual write can trigger the function first.

Turn sharing off in these cases:

- Your code expects a new reference after each refetch. For example, it tells an optimistic object from the one that the server sent. If both are equal, the cache keeps the optimistic object.
- A large response changes on every fetch. The comparison then costs time and saves no renders.

## Compare private fields

A decoded instance usually gets its private fields from its other fields, so the default is safe for a response. If a Schema transform or your own code sets a private field, implement Effect's `Equal` on the class. Compare all fields, because `Equal.equals` uses the same method everywhere:

```ts
import { Equal, Hash, Schema } from "effect";

export class Weight
  extends Schema.Class<Weight, { readonly brand: unique symbol }>("Weight")({
    grams: Schema.Finite,
  })
  implements Equal.Equal
{
  #unit = "g";

  shownIn(unit: string) {
    const weight = new Weight(this);
    weight.#unit = unit;
    return weight;
  }

  [Hash.symbol]() {
    return Hash.string(`${this.grams} ${this.#unit}`);
  }

  [Equal.symbol](that: unknown) {
    return (
      that instanceof Weight &&
      that.grams === this.grams &&
      that.#unit === this.#unit
    );
  }
}
```

This works at every depth, also inside an `Option` or a `Map`. Do not change cached values in place, because Effect remembers the result of a comparison.

## Use your own comparison

TanStack Query also accepts a function. It replaces the default for the whole result. This one keeps the old response if a `Map` or `Set` only changed its order. `Snapshot` is the Schema of the response:

```ts
const isSnapshot = Schema.is(Snapshot);
const sameSnapshot = Schema.toEquivalence(Snapshot);

export const shareSnapshot = (previous: unknown, incoming: unknown) =>
  isSnapshot(previous) &&
  isSnapshot(incoming) &&
  sameSnapshot(previous, incoming)
    ? previous
    : incoming;
```

```ts
const read = configureUtils(rpc.read, {
  query: { structuralSharing: shareSnapshot },
});
const options = read.queryOptions({ select: (data) => data.readings.length });
```

The function gets the whole cached value of a view, such as `{ pages, pageParams }` for an infinite query. This one checks for a `Snapshot`, so set it on `query` only. If one reading changes, it replaces all of them. To compare references in a test, read the data with `getQueryData`. `queryClient.query` returns the new value from before the comparison.
