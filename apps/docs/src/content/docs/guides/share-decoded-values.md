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

## Know what is compared

The cache keeps an old value only if the new one has the same class and the same content:

| Value | Equal when |
| --- | --- |
| Plain objects, arrays, `Schema.Class` instances | All own properties are equal |
| `Date`, `URL` | The timestamp or the address is equal |
| `Uint8Array` | All bytes are equal |
| `Map`, `Set` | The entries are equal and in the same order |
| `DateTime`, `Duration`, `BigDecimal` | The value, the name of the time zone, and the scale are equal |
| `Option`, `Result`, and other values that implement Effect's `Equal` | All own properties are equal and `Equal.equals` returns true |

The cache replaces every other value, because the comparison cannot see all of its state. Examples are `HashMap`, `HashSet`, `URLSearchParams`, `Headers`, `Redacted`, subclasses of `Date` or `Map`, and classes that do not come from `Schema.Class`. The comparison also cannot see private fields of a `Schema.Class`. For a class with private fields, use [your own comparison](#define-the-decoded-semantics).

A `liveOptions` query compares each value with the one before it. It keeps the cached value when its stream starts again, so it also compares values across runs.

## Turn it off

Set `structuralSharing: false` on one call, on a leaf or branch with `configureUtils`, or in the QueryClient defaults:

```ts
const plainQueryClient = new QueryClient({
  defaultOptions: { queries: { structuralSharing: false } },
});
```

An option on the call wins over `configureUtils`, and `configureUtils` wins over the QueryClient defaults. The QueryClient default applies only to objects and arrays that a query fetches. For `select` results, `setQueryData`, and plain strings or numbers, set the option on the call or with `configureUtils`.

Turn sharing off in these cases:

- Your code expects a new reference after each refetch. For example, it tells an optimistic object from the one that the server sent. If both are equal, the cache keeps the optimistic object.
- A large response changes on every fetch. The comparison then costs time and saves no renders.

## Define the decoded semantics

Use `schemaStructuralSharing` when the default comparison does not fit. For example, a class has private fields, or the order of a `Map` does not matter. You supply a Schema and an equivalence, which is a function that decides if two values are equal.

This class compares its `attachment` field by reference and its other fields by content:

```ts
import { schemaStructuralSharing } from "@ueberbrot/effect-api-query/advanced";
import { Equivalence, Schema } from "effect";

export class Reading extends Schema.Class<
  Reading,
  { readonly brand: unique symbol }
>("Reading")({
  id: Schema.Int,
  observedAt: Schema.DateFromString,
  values: Schema.ReadonlyMap(Schema.String, Schema.Int),
  labels: Schema.ReadonlySet(Schema.String),
  note: Schema.OptionFromNullOr(Schema.String),
  attachment: Schema.Unknown.pipe(
    Schema.overrideToEquivalence(() => Equivalence.strictEqual())
  ),
}) {}

export const Snapshot = Schema.Struct({
  revision: Schema.Int,
  readings: Schema.Array(Reading),
});
```

`Schema.toEquivalence(Reading)` compares the fields that the Schema declares. Maps and sets are equal in any order. If an instance has state outside those fields, write an equivalence that includes it. `Schema.Unknown` does not compare by reference unless you override it as shown.

Do not change cached values in place. Effect can cache the result of a comparison.

## Reuse equivalent records

Pass the Schema of one record and its equivalence:

```ts
export const shareSnapshot = schemaStructuralSharing(Reading, {
  equivalence: Schema.toEquivalence(Reading),
});
```

`shareSnapshot` walks through plain objects and arrays. It uses your equivalence for each value that matches the Schema. An equal reading keeps the old instance. A changed reading is replaced as a whole.

The Schema and the equivalence must run synchronously and without services. If one of them throws, the error propagates. Data that contains itself throws a `TypeError`. Sparse arrays and objects with getters or symbol keys are replaced without a comparison.

Set the function on a leaf:

```ts
const read = configureUtils(rpc.read, {
  query: { structuralSharing: shareSnapshot },
});
const options = read.queryOptions({ select: (data) => data.readings.length });
```

You can also set it on one call or in the QueryClient defaults. To compare references in a test, read the data with `getQueryData`. `queryClient.query` returns the new value from before the comparison.

## Include HTTP metadata

A metadata view caches `{ data, status, headers }`. The same function works there, because it walks through the outer object:

```ts
export const shareMetadataSnapshot = shareSnapshot;
```

```ts
const metadata = configureUtils(http.readings.read, {
  metadata: { structuralSharing: shareMetadataSnapshot },
});
```
