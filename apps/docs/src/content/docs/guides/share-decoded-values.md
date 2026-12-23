---
title: Share Decoded Values
description: Keep references to decoded values that did not change between fetches.
---

When a refetch returns equal data, the cache keeps the old references. TanStack Query does this for plain JSON values. Generated query, infinite, live, and metadata options also do it for decoded values: `Date`, `URL`, `Uint8Array`, `Map`, `Set`, `Option` and other Effect data types, and `Schema.Class` instances. A component that selects an unchanged value does not render again.

You do not have to configure anything:

```ts
const options = rpc.users.get.queryOptions({ input: { id: 7 } });

const before = await queryClient.query(options);
await queryClient.query(options);
const after = queryClient.getQueryData(options.queryKey);
// before === after when the second response is equal
```

If one record changes, the cache replaces that record and the containers around it. Comparisons follow array positions, so a reorder does not match records by ID.

## Know what is compared

The cache keeps an old value only if the new one has the same class and the same content:

| Value | Equal when |
| --- | --- |
| Plain objects, arrays, `Schema.Class` instances | All own properties are equal |
| `Date`, `URL` | The timestamp or the address is equal |
| `Uint8Array` | All bytes are equal |
| `Map`, `Set` | The entries are equal and in the same order |
| `DateTime`, `Duration`, `BigDecimal` | Effect's `Equal.equals` returns true |
| `Option`, `Result`, and other values that implement Effect's `Equal` | All own properties are equal and `Equal.equals` returns true |

Every other value is replaced, because its state can be hidden. Examples are `URLSearchParams`, `Headers`, `Redacted`, subclasses of `Date` or `Map`, and classes that do not come from `Schema.Class`. If you add private state to a `Schema.Class`, the comparison cannot see it. Use [your own comparison](#define-the-decoded-semantics) for that class.

A `liveOptions` query compares each value with the one before it. An accumulated `streamedOptions` query keeps its earlier elements, because it appends to them. When a stream starts again, these views clear the cached value first, so nothing carries over. An accumulated query with `refetchMode: "append"` keeps its history.

## Turn it off

Set `structuralSharing: false` for one call, for a leaf or branch through `configureUtils`, or in the QueryClient defaults. A function replaces the comparison:

```ts
const plainQueryClient = new QueryClient({
  defaultOptions: { queries: { structuralSharing: false } },
});
```

The call-site option wins over `configureUtils`, and `configureUtils` wins over the QueryClient defaults. `structuralSharing: true` means the comparison from this page.

The QueryClient default covers data that a generated query fetches. Results of `select` and values from `setQueryData` still use the comparison from this page. To change it for them too, set the option on the call or through `configureUtils`.

Turn it off if your code uses a new reference as the sign of a refetch, for example to tell an optimistic object from one that the server sent. An equal answer keeps the optimistic object. You can also compare `dataUpdatedAt` from the query state.

A comparison of 1,000 plain records takes about 1.6 times as long as TanStack's own comparison, which was about 0.9 ms instead of 0.6 ms on one laptop. Turn it off for large responses that change on every fetch.

## Define the decoded semantics

Use `schemaStructuralSharing` when the default comparison does not fit, for example for a class with private state, a field that you compare by reference, or maps whose order does not matter. You supply the Schema and the equivalence.

This snapshot contains Schema class instances, dates, maps, sets, and Effect Options. The model compares the `attachment` field by reference. Put the model and callbacks in your cache module.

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

`Schema.toEquivalence(Reading)` compares declared decoded fields. Dates compare by timestamp. These maps and sets compare primitive contents regardless of insertion order. Options compare their case and value. Keep cached values unchanged. A frozen outer object does not freeze a Date, Map, Set, or its contents, and Effect can cache comparisons.

If an instance has extra state, getters, or mutable values, define how to compare them or use reference equality. `Schema.Unknown` alone does not give reference equality. Compare decoded values according to how your application uses them.

## Reuse equivalent records

Derive the equivalence once for one reading. Pass it with the reading Schema.

```ts
export const shareSnapshot = schemaStructuralSharing(Reading, {
  equivalence: Schema.toEquivalence(Reading),
});
```

The callback also works in QueryClient defaults and on selected values. It uses the supplied equivalence for Schema-valid atoms and recursively compares plain objects and dense arrays. Sparse arrays, arrays with custom prototypes, and plain containers with unsupported properties such as accessors or symbols pass through without Schema validation. Schema class instances can still be validated as atoms. An incoming cycle through supported containers throws `TypeError` before Schema validation or equivalence. Shared acyclic references are valid.

Both Schema validation and equivalence must run synchronously without services. Defects, asynchronous checks, missing services, and thrown equivalence errors propagate. The helper compares decoded values and leaves them unfrozen. Keep both inputs unchanged.

An equivalent reading keeps the old instance and its references. A changed reading uses the entire incoming instance. If only `revision` changes, the array can keep its reference. Comparisons follow array positions, so a reorder does not match records by ID.

Import `configureUtils` from `@ueberbrot/effect-api-query` where you create `rpc`. Enable the callback for this leaf.

```ts
const read = configureUtils(rpc.read, {
  query: { structuralSharing: shareSnapshot },
});
const options = read.queryOptions({ select: (data) => data.readings.length });
```

Pass the same callback to a buffered HTTP builder or set it on one call. Inspect reconciled references with `getQueryData` or an observer. In the checked Query version, an imperative fetch returns the value before cache reconciliation.

## Include HTTP metadata

A metadata view caches `{ data, status, headers }`. The helper can traverse the envelope and compare its decoded values.

```ts
export const shareMetadataSnapshot = shareSnapshot;
```

Set the callback on the metadata view.

```ts
const metadata = configureUtils(http.readings.read, {
  metadata: { structuralSharing: shareMetadataSnapshot },
});
```

Fetched metadata envelopes and raw headers stay frozen after the callback. Decoded data stays application-owned. Manual values, initial values, hydration, and selection keep their existing ownership. For transfer, use paired [hydration codecs](/effect-api-query/guides/hydrate-query-views/).

See the compiled [model and callbacks](https://github.com/ueberBrot/effect-api-query/blob/main/tests/types/docs-structural-sharing.ts) and [factory setup](https://github.com/ueberBrot/effect-api-query/blob/main/tests/types/docs-structural-sharing-use.ts).

## Measure the application workload

Compare equivalent and changed results using your actual cache and rendering workload. Validation and traversal add work, so measure what retained references save. Include extra or private state in the equivalence if it affects the result.

`vp run sharing-baseline` compares native sharing, the helper, a manual recipe, and disabled sharing on cache writes. See [performance](/effect-api-query/reference/performance/) for the measurement setup. Measure decoding, transport, and rendering separately for end-to-end costs.
