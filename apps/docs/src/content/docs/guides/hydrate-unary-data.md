---
title: Hydrate Unary Data
description: Transfer DTOs or rich Schema values with dehydrateQueries and hydrateQueries, and keep them consistent with client refetch.
---

Choose a cache data shape before you add server rendering. Use the same contract, prefix, and inputs on both sides. Give server and browser separate QueryClients. Cancel outstanding queries before you dispose of resources. For a handler that calls the API with the user's token, see [create a tree for each server request](/effect-api-query/concepts/client-lifecycle/#create-a-tree-for-each-server-request).

These examples transfer successful profile reads and omit mutations. For pages, stream data, and HTTP metadata, see [hydrate query views](/effect-api-query/guides/hydrate-query-views/).

## Transfer rich values with a contract registry

If components need methods or rich values, keep decoded objects in the cache. This `Profile` encodes bigint credits as a decimal string and its `Uint8Array` avatar as base64. Decoding restores the instance and its `summary` method.

Define the rich success Schema in the contract.

```ts
export class Profile extends Schema.Class<
  Profile,
  { readonly brand: unique symbol }
>("Profile")({
  name: Schema.String,
  credits: Schema.BigIntFromString,
  avatar: Schema.Uint8ArrayFromBase64,
}) {
  summary(): string {
    return `${this.name}: ${this.credits} credits`;
  }
}
```

Derive a registry from the contract with `createContractHydrationRegistry`. Pass the same `keyPrefix` as the utility tree. Then send the snapshot with `dehydrateQueries` and restore it with `hydrateQueries`. All three come from `@ueberbrot/effect-api-query`.

```ts
const profileRegistry = createContractHydrationRegistry(profileGroup, {
  keyPrefix: ["profile", "rpc"],
});

const sendProfiles = async (queryClient: QueryClient) =>
  JSON.stringify(await dehydrateQueries(queryClient, profileRegistry));

const receiveProfiles = async (queryClient: QueryClient, json: string) =>
  hydrateQueries(queryClient, profileRegistry, JSON.parse(json));
```

On the server, prefetch with `profileRpcOptions` from the [rich-value example](https://github.com/ueberBrot/effect-api-query/blob/main/tests/types/docs-hydration-rich.ts), then await `sendProfiles`. In the browser, await `receiveProfiles` before the first query reads the cache. Both the hydrated value and a later refetch contain a `Profile` with bigint credits and bytes.

The helpers take these arguments:

- `dehydrateQueries(queryClient, registry)` returns a `Promise<DehydratedState>` with encoded data.
- `hydrateQueries(queryClient, registry, state)` decodes `state` into `queryClient` and returns a `Promise<void>`.

Create the registry from the same contract and with the same `keyPrefix` as the tree that reads the cache. A registry recognizes only the keys of that tree. With another prefix, `dehydrateQueries` leaves the queries out, and `hydrateQueries` rejects with a `HydrationCodecError` that has the code `UnknownQuery`.

`dehydrateQueries` keeps only successful, settled queries that the registry recognizes. It leaves out mutations, failed queries, queries that are still fetching, and queries from other trees. It encodes the data of each query. `hydrateQueries` decodes every entry first and then hydrates the cache in one step. If one entry fails to decode, the Promise rejects and the cache stays unchanged.

A registry covers one utility tree. For RPC and HTTP trees in one snapshot, combine their registries with `createHydrationRegistry` from `@ueberbrot/effect-api-query/advanced`. See the [Start snapshot module](https://github.com/ueberBrot/effect-api-query/blob/main/examples/tanstack-start/src/lib/snapshot-preparation.ts).

The two Promise helpers work only when the codecs need no services. If a codec needs services, see [finish effectful preparation](#finish-effectful-preparation-before-publishing-or-hydrating).

A contract registry also derives codecs for untyped JSON fields. `Schema.Json` and `Schema.Json.pipe(Schema.decodeTo(Schema.Unknown))` both work, but they decode to different types. `Schema.Json` gives the `Schema.Json` type, a JSON value. The second form gives `unknown`. A plain `Schema.Unknown` field needs a codec override. See [hydrate query views](/effect-api-query/guides/hydrate-query-views/#derive-a-registry-from-the-contract).

`structuredClone` preserves bigint and typed arrays in memory. It copies class properties without their prototype and methods. Use a codec to send those values as JSON and restore the same representation as a later fetch.

## Keep DTOs in both caches

If components need plain data, return a JSON-safe data transfer object (DTO). This contract uses decimal strings for credits and base64 strings for binary data. The ready client returns the same shape on both sides.

Import `Schema` from `effect` and define the DTO in your shared contract.

```ts
const ProfileDto = Schema.Struct({
  name: Schema.String,
  credits: Schema.String,
  avatar: Schema.String.check(Schema.isBase64()),
});
```

A DTO needs no codec, so the native `dehydrate` and `hydrate` functions of TanStack Query are enough. The [complete DTO example](https://github.com/ueberBrot/effect-api-query/blob/main/tests/types/docs-hydration-dto.ts) includes both factories, `snapshotDto`, and `hydrateDto`. A contract registry with `dehydrateQueries` also works, and it filters out failed and unregistered queries for you.

Prefetch with `queryClient.query(dtoRpcOptions(rpcClient))` or its HTTP equivalent. Send `snapshotDto(queryClient)` through your framework. Call `hydrateDto` on the browser cache before its first query. The example keeps data fresh for 60 seconds to prevent an immediate duplicate read. Refetches keep the same DTO shape.

If your domain uses classes, convert them to DTOs in the operation or ready-client adapter. A hook's `select` changes its return value while the cache keeps the full response.

## Use native serialization callbacks

TanStack Query can also run a codec through its own `serializeData` and `deserializeData` options. Pair `serializeData: Schema.encodeUnknownSync(Profile)` on the server with `defaultOptions: { deserializeData: Schema.decodeUnknownSync(Profile) }` in the browser. The [rich-value example](https://github.com/ueberBrot/effect-api-query/blob/main/tests/types/docs-hydration-rich.ts) has `snapshotProfile` and `hydrateProfile`. It selects queries with `meta.snapshot === "profile"`.

For a codec bound to one leaf, import `queryViewCodec` and `hydrationCallbacks` from `@ueberbrot/effect-api-query/advanced`. `queryViewCodec(leaf, "query", Profile)` binds the codec. `hydrationCallbacks(codec)` returns the native callbacks for a service-free codec. Filter for matching successful queries yourself.

Native callbacks must finish synchronously without required services. They decode one entry at a time, so a failure can leave earlier entries in the cache. Handle a thrown codec error in your rendering or hydration code.

## Finish effectful preparation before publishing or hydrating

If a codec needs services, `dehydrateQueries` and `hydrateQueries` cannot provide them. Prepare the whole snapshot in Effect with your runtime, then call the synchronous TanStack APIs. The example adds an app service that runs before Profile encoding and decoding.

Use `PreparedProfile` and its services from the [asynchronous example](https://github.com/ueberBrot/effect-api-query/blob/main/tests/types/docs-hydration-async.ts). Its hydration function decodes all entries before changing the cache.

```ts
const prepareProfileHydration = Effect.fnUntraced(function* (
  queryClient: QueryClient,
  json: string
) {
  const snapshot: DehydratedState = JSON.parse(json);
  const queries = yield* Effect.forEach(snapshot.queries, (query) =>
    Schema.decodeUnknownEffect(PreparedProfile)(query.state.data).pipe(
      Effect.map((data) => ({ ...query, state: { ...query.state, data } }))
    )
  );
  yield* Effect.sync(() => hydrate(queryClient, { ...snapshot, queries }));
});
```

Provide `HydrationPreparation` through the app Context or ManagedRuntime. Await `prepareProfileSnapshot` before sending JSON. Await `prepareProfileHydration` before the browser reads the cache. A decoding failure leaves the destination cache untouched.

Keep the preparation runtime alive until the Effect completes, then dispose of it with your other resources.

Both caches keep decoded `Profile` values. Only the snapshot contains encoded data. Schema validates each profile. Use the matching app encoder for the snapshot and make sure query keys and metadata also survive JSON transport.

## Omit failed queries by default

`dehydrateQueries` omits failed queries for you. With the native `dehydrate`, use `defaultShouldDehydrateQuery` to select successful queries. A successful entry can retain an earlier failure reason. Before sending a public snapshot, also require `state.error` and `state.fetchFailureReason` to be `null`. The browser can refetch omitted entries with its own client.

To transfer a failure, encode and decode `state.error` and `state.fetchFailureReason` separately. Native data callbacks only transform data. Allowlist public tags and fields. Leave out private messages, defects, and transport details.

Restore the error behavior your UI needs. A plain DTO needs explicit reconstruction to pass a package error class guard.

See [handle failures](/effect-api-query/guides/handle-failures/) and [retry queries](/effect-api-query/guides/retry-queries/) for failures on each client. For router ownership and cleanup, see [TanStack Start](/effect-api-query/guides/tanstack-start/) and [Next.js](/effect-api-query/guides/nextjs/).
