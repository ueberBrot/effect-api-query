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

If a response uses the same object twice, the cached result keeps that link. For example, when `response.row` is a key in `response.prices`, a refetch preserves the result of `prices.has(row)`. If the service later returns two distinct objects with equal fields, the lookup now misses. The cache can take the whole incoming response to keep these identities or a cycle intact.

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

If an incoming array or record has an own getter or setter, the cache takes that value without calling the accessor. If only the old value has an accessor, the cache can still reuse equal siblings. For example, a getter for the old `status` does not prevent sharing the `data` field. When only some entries change, the cache preserves ordinary fields named `constructor` or `__proto__` as data.

Adding a property to a `Date`, `URL`, `Uint8Array`, `Map`, `Set`, `DateTime`, `Duration`, or `BigDecimal` makes the cache use the incoming value. This includes non-enumerable fields and symbols. You can freeze a decoded `BigDecimal`. The cache compares its coefficient and scale directly, so a refetch never needs to write a normalized value to it.

To check a byte view for extra properties, JavaScript enumerates one key per byte. Above 64 KiB the cache takes the new view without that allocation, even if the bytes match. If the server assigns a new revision whenever any field changes, a [custom comparison](#use-your-own-comparison) can compare revisions instead.

The comparison can inspect the root and up to 500 nested object levels. Beyond that it takes the incoming branch. When combining old and new fields, it checks own data fields and entries of maps and sets for links. If a new branch contains a byte view too large to inspect, the cache can take the whole response. Put links in data fields when you need them to survive a refetch. Getters and private fields can hide links.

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

If a `persister` writes a fetched object back to its own key with `setQueryData`, pass the callback to `queryOptions`, `metadataOptions`, `infiniteOptions` or `configureUtils`. Pass `getNextPageParam` to `infiniteOptions`. The builder keeps these manual writes separate from the final fetch, so the QueryClient's sharing function runs once for the fetched result. A callback that you add to the returned options later or supply through QueryClient defaults bypasses this protection.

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
