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

Derive a registry from the contract with `createContractHydrationRegistry`. Then send the snapshot with `dehydrateQueries` and restore it with `hydrateQueries`. All three come from `@ueberbrot/effect-api-query`.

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

Create the registry from the same contract and with the same `keyPrefix` as the tree that reads the cache. With another prefix, `dehydrateQueries` leaves the queries out, and `hydrateQueries` rejects with a `HydrationCodecError` that has the code `UnknownQuery`.

`dehydrateQueries` keeps only successful, settled queries that the registry recognizes. It leaves out mutations, failed queries, queries that are still fetching, and queries from other trees. `hydrateQueries` decodes every entry first and then hydrates the cache in one step. If one entry fails to decode, the Promise rejects and the cache stays unchanged.

The two Promise helpers work only when the codecs need no services. If a codec needs services, see [prepare a snapshot with services](/effect-api-query/guides/hydrate-query-views/#prepare-a-snapshot-with-services).

To combine RPC and HTTP registries in one snapshot, or to transfer untyped JSON fields, see [derive a registry from the contract](/effect-api-query/guides/hydrate-query-views/#derive-a-registry-from-the-contract).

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

## Omit failed queries by default

`dehydrateQueries` omits failed queries for you. With the native `dehydrate`, use `defaultShouldDehydrateQuery` to select successful queries. A successful entry can retain an earlier failure reason. Before sending a public snapshot, also require `state.error` and `state.fetchFailureReason` to be `null`. The browser can refetch omitted entries with its own client.

To transfer a failure, encode and decode `state.error` and `state.fetchFailureReason` separately. Native data callbacks only transform data. Allowlist public tags and fields. Leave out private messages, defects, and transport details.

Restore the error behavior your UI needs. A plain DTO needs explicit reconstruction to pass a package error class guard.

See [handle failures](/effect-api-query/guides/handle-failures/) and [retry queries](/effect-api-query/guides/retry-queries/) for failures on each client. For router ownership and cleanup, see [TanStack Start](/effect-api-query/guides/tanstack-start/) and [Next.js](/effect-api-query/guides/nextjs/).
