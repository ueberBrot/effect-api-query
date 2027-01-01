# Defaults, filters, writes, and cache owners

## Register native defaults and filters

Build the QueryClient and utilities once per owner and reuse them across renders. Register global defaults, then prefixes from broad to specific. TanStack merges them in registration order. Omit a field to inherit it. Explicit `initialData: undefined` clears an inherited seed. `staleTime: 0` overrides freshness. Keep selection and input at the call site.

```ts
import { QueryClient } from "@tanstack/query-core";
import { createRpcQueryUtils } from "@ueberbrot/effect-api-query";
import {
  createQueryFilter,
  viewPrefix,
} from "@ueberbrot/effect-api-query/advanced";
import { Effect, Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import type { RpcClient } from "effect/rpc";

export const users = RpcGroup.make(
  Rpc.make("users.read", {
    payload: {
      id: Schema.FiniteFromString,
      locale: Schema.String.pipe(
        Schema.withConstructorDefault(Effect.succeed("en"))
      ),
    },
    success: Schema.Struct({
      id: Schema.Finite,
      name: Schema.String,
      locale: Schema.String,
    }),
  })
);

export function userCache(
  client: RpcClient.RpcClient<RpcGroup.Rpcs<typeof users>>
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const rpc = createRpcQueryUtils(users, { client, keyPrefix: ["users-app"] });
  queryClient.setQueryDefaults(rpc.key(), { staleTime: 30_000 });
  queryClient.setQueryDefaults(rpc.users.key(), { gcTime: 600_000 });
  const queryPrefix = viewPrefix(rpc.users.read, "query");
  queryClient.setQueryDefaults(queryPrefix, { staleTime: 60_000 });
  return {
    queryClient,
    selected: rpc.users.read.queryOptions({
      input: { id: 1 },
      initialData: undefined,
      select: (user) => user.name,
    }),
    exact: {
      queryKey: rpc.users.read.queryKey({ input: { id: 1 } }),
      exact: true as const,
    },
    userReads: rpc.users.queryFilter({ view: "query" }),
    everyLocale: createQueryFilter(rpc.users.read, "query", (id: number) => ({
      id: String(id),
    }))(1),
  };
}
```

Hooks, observers, and `queryClient.query` apply selection. The cache retains decoded data. Set hashing through QueryClient global or prefix defaults and keep it stable. Per-call hashes are rejected. A stream refetch fails with `UnsupportedQueryHash` if hashing changed after its entry was created. Retire the cache before changing hashing. Mutation keys and defaults are separate.

Use `createQueryFilter` from the advanced subpath to bind a leaf and view to a projection into the actual key shape. By default, the projection takes the leaf's input. Annotate its parameter for a scalar or partial input. Return strict JSON. The helper copies and freezes it without running the constructor or filling defaults.

`everyLocale` matches the encoded string ID for all locales. The exact key fills in `locale: 'en'`. Match the output of the active encoder. Default HTTP keys keep request labels and lowercase headers. If an encoder returns only a scalar, use a broad prefix or exact key.

Use generated filters with native `invalidateQueries` or `cancelQueries`. The complete caller key prefix occupies one versioned segment, so roots and branches match the full namespace even when the original tuple contains objects or arrays. A view prefix covers every input and policy in that view. It is frozen and has no DataTag. Stream keys include policy.

Pass `userReads` directly to `queryClient.invalidateQueries`. Root and branch filters use paths without constructing lazy leaves. Omit `exact` to include descendants. Within a branch, a view with no matching leaves selects nothing.

On a queryable leaf, omit `view` to select all views. Pass `{ view, input }` with raw or prepared input to match that complete canonical input. Use `createQueryFilter` for partial input. For streams, omit policy options to match across policies. Supply policy options to match the key builder's canonical policy, including configured defaults and SSE decoder settings. Supply `maxChunks` for this match if the accumulated view has no configured retention. Omit input to match across inputs. For an exact key, pass `exact: true` with the complete input when required and the stream policy.

## Run a leaf directly

Use `leaf.call({ input, signal })` to run a unary RPC or buffered HTTP endpoint outside the cache. Omit input for an inputless leaf. Pass a prepared input only to its originating queryable leaf or a configured or tracked copy. For buffered multipart HTTP, pass the decoded request with its `FormData` payload.

Use `rpcOptions` to pass headers or context to a unary RPC. `call` uses the tree's Layer or runtime and follows query-owner tracking. It preserves successful `undefined` and wraps a failed Exit with operation `"call"`. HTTP uses decoded-only mode.

Use `leaf.effect({ input })` to compose the client's Effect. In a Layer-owned tree, the returned Effect already has the Layer context and needs no services. With a ready client, provide any services and run it in the app. Both methods skip Query view policies. A streaming leaf has `leaf.toStream({ input })` instead, which returns the client's decoded Stream. `dispose()` does not wait for such an Effect or Stream, so interrupt it first.

## Classify execution failures

Narrow the result of `getDeclaredError(query.error)` (see [SKILL.md](../SKILL.md#handle-failures-and-cleanup)) as a discriminated union. `InferDeclaredError<typeof leaf>` includes client, Layer, and typed transport errors.

In this fragment, `user` is a query result for an RPC that declares a tagged `NotFound` error with an `id` field.

```ts
import { getDeclaredError } from "@ueberbrot/effect-api-query";

const failure = getDeclaredError(user.error);
if (failure?._tag === "NotFound") {
  console.log(`No user has ID ${failure.id}`);
}
```

Pass `retryExecutionError({ shouldRetry, maxRetries })` as the TanStack `retry` predicate. `shouldRetry` receives the single typed failure and the zero-based failure count. Omit it to use `isRetryableFailure`, which accepts RPC and HTTP transport failures, timeouts, and HTTP 408, 429, 500, 502, 503, and 504 responses (the set of `HttpClient.isTransientResponse`), and rejects declared errors and other statuses such as 501. For queries and streams, the default also retries a connection lost while the response body arrives. For a mutation or a direct `call`, a lost body alone is no reason to retry, because the server may have finished the write. The default limit is three retries. The predicate stops on defects, interrupts, composite Causes, and unwrapped errors. For queries and streams, an HTTP error response that does not decode, such as a gateway page on a declared status, counts as one failure: its `HttpClientError`. A stream restarts from the beginning, so set `retry: false` with `refetchMode: "append"` when the server replays history.

To retry a declared error of your own as well, keep the transient rule inside `shouldRetry`. Your function replaces the default, so a lost body on a success status is then not retried. In this fragment, `RetryLater` is a tagged error that the contract declares.

```ts
import {
  isRetryableFailure,
  retryExecutionError,
} from "@ueberbrot/effect-api-query";
import { Schema } from "effect";

const retry = retryExecutionError({
  maxRetries: 2,
  shouldRetry: (failure) =>
    Schema.is(RetryLater)(failure) || isRetryableFailure(failure),
});
```

To show a retry button, pass the result of `getDeclaredError` to `isRetryableFailure`.

RPC over HTTP ignores the HTTP status, so a gateway 502 with an HTML body fails with an `RpcClientError` whose reason is `RpcClientDefect`, and `isRetryableFailure` returns `false` for it. To retry it, filter statuses on the protocol's HTTP client: `RpcClient.layerProtocolHttp({ url }).pipe(Layer.updateService(HttpClient.HttpClient, HttpClient.filterStatusOk), Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer]))`. Keep `Layer.updateService`: the `transformClient` option rejects `filterStatusOk` because it adds an error type. Declared errors arrive with status 200 and stay unchanged.

### Follow a server's Retry-After

Add `withRetryAfter()` from `@ueberbrot/effect-api-query` to the HTTP client Layer. It waits as long as a 429 or 503 response asks in `Retry-After` and sends the request again, for every query, mutation, stream, and direct call of the tree.

```ts
import {
  createHttpApiQueryUtils,
  withRetryAfter,
} from "@ueberbrot/effect-api-query";
import { FetchHttpClient } from "effect/http";

const http = createHttpApiQueryUtils(AppApi, {
  baseUrl: "http://localhost:3000",
  layer: FetchHttpClient.layer.pipe(withRetryAfter()),
});
```

For RPC over HTTP, provide `FetchHttpClient.layer.pipe(withRetryAfter())` to `RpcClient.layerProtocolHttp`. Defaults are `{ maxRetries: 3, maxDelay: "30 seconds" }`. After the last retry, or if the server asks for more than `maxDelay`, the query fails and `retryExecutionError` does not retry it, except a declared error that your own `shouldRetry` accepts. A response without a valid header or to a request with a streamed body returns at once, and the TanStack `retry` predicate applies. A gateway can send 503 after it forwarded a write, so make a write idempotent if it must not run twice. A browser reads the header across origins only if the server sends `Access-Control-Expose-Headers: Retry-After`.

## Assemble contract-associated policies

Pass the map to `configureUtils`. For a map in its own module, add `satisfies UtilsConfiguration<typeof rpc>`, or `satisfies UtilsConfiguration<ReturnType<typeof makeRpc>>` when a function creates the tree. That function must return the tree without the policy, or the type refers to itself. Add `as const` before `satisfies` to keep number literals visible to builders.

Keep the declaration shared. Put policy values, callbacks, cache access, and runtime choices in the app. `configureUtils` checks paths, views, and fields. It copies policy values and interceptor arrays. Keep retained values and dependencies unchanged. Leaf callbacks keep concrete types. Optimistic context stays local.

Set SSE decoder defaults on the SSE leaf's `streamed.sseOptions` or `live.sseOptions`, including inside a `paths` entry. `configureUtils` copies those settings for both keys and options.

For the full example, see [defaults and policies](https://ueberbrot.github.io/effect-api-query/guides/query-defaults/).

## Configure shared behavior

Put view options beside `interceptors`. Mutations also accept `callbacks`. Use `paths` for descendants, such as `"users.get"` on the tree or `"get"` on the users branch. Configure a leaf directly when two HTTP nodes produce the same joined path. `configureUtils` returns frozen copies with the same keys and prepared-input owner.

This factory shares freshness and declares which reads a mutation changes.

```ts
import {
  configureUtils,
  createRpcQueryUtils,
} from "@ueberbrot/effect-api-query";
import type { QueryPolicy } from "@ueberbrot/effect-api-query";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import type { RpcClient } from "effect/rpc";

export const directory = RpcGroup.make(
  Rpc.make("users.get", {
    payload: { id: Schema.Int },
    success: Schema.Struct({ id: Schema.Int, name: Schema.String }),
  }),
  Rpc.make("users.rename", {
    payload: { id: Schema.Int, name: Schema.String },
    success: Schema.Void,
  })
);

export function userPolicies(
  client: RpcClient.RpcClient<RpcGroup.Rpcs<typeof directory>>
) {
  const rpc = createRpcQueryUtils(directory, {
    client,
    keyPrefix: ["directory-app"],
  });
  const policy = {
    staleTime: (query) => (query.state.data === undefined ? 0 : 60_000),
    retry: false,
  } satisfies QueryPolicy<typeof rpc.users.get>;
  const read = configureUtils(rpc.users.get, { query: policy });
  const rename = configureUtils(rpc.users.rename, {
    mutation: { invalidates: [rpc.users] },
  });
  return {
    read,
    rename,
    selected: read.queryOptions({
      input: { id: 1 },
      select: (user) => user.name,
    }),
    refreshed: read.queryOptions({ input: { id: 2 }, staleTime: 0 }),
  };
}
```

An `invalidates` target is a tree, a branch, a leaf, or a native query filter. Pass a function to choose targets from the result: `({ data, input }) => [rpc.users.get.queryFilter({ view: "query", input: { id: input.id } })]`. The invalidation starts after each success and before the callbacks, so a call-site `onSuccess` keeps it.

- The mutation settles without waiting for the refetches. To wait for fresh data, return `queryClient.invalidateQueries(filter)` from `onSuccess`.
- `setQueryData` in `onSuccess` marks an invalidated query as fresh again. Invalidate it after that write.
- The most specific scope wins, and `[]` turns a broader list off. On a tree or branch, a function gets `data` and `input` as `unknown`.
- A branch target reconnects its streams. Use `rpc.users.queryFilter({ view: "query" })` to leave them open.
- `leaf.call()` has no QueryClient, so it invalidates nothing.
- For overlapping optimistic writes, invalidate once after the last pending write as [below](#write-one-entity-optimistically), because a refetch between two writes can restore an old value.

Use the same contract to run an authorization check before writing.

```ts
export function authorizedRename(
  client: RpcClient.RpcClient<RpcGroup.Rpcs<typeof directory>>,
  authorize: (id: number) => Promise<void>
) {
  const rpc = createRpcQueryUtils(directory, {
    client,
    keyPrefix: ["directory-app"],
  });
  return configureUtils(rpc.users.rename, {
    mutation: {
      interceptors: [
        async ({ input, next }) => {
          await authorize(input.id);
          return await next();
        },
      ],
    },
  });
}
```

Defaults apply from QueryClient to tree, branch, leaf, and call site. Keep input, selection, initial and placeholder data, page mapping, adapter controls, and optimistic context local. Set history controls in `streamed` to share them between options and keys.

Leaf callbacks get the view's data and error types, or the mutation's result and variables. Use `QueryPolicy<typeof leaf, View>` or `MutationPolicy<typeof leaf>` for reusable policies. Shared tree and branch callbacks get `unknown` because their leaves can differ.

More specific mutation callbacks replace broader callbacks by default. Set `mutation.callbacks: "compose"` to run the shared callback first, then the narrower one. This applies to `onSuccess`, `onError`, and `onSettled`. A rejection stops the pair and follows TanStack's error handling. Define `onMutate` at the call site to retain its result type. A scope's composed callbacks remain active if a narrower scope uses replacement. An explicit JavaScript `undefined` callback override clears that callback's composed defaults. At one mutation scope, later callbacks replace earlier ones. The latest supplied mode applies to the merged policy.

Interceptors wrap every execution attempt, including retries. They run tree, branch, then leaf, with the first entry outermost. Call `next` at most once. For pagination it returns one page. Mutation interceptors also receive input, and a direct call has no native context. Forward the query signal. Skipped queries stay disabled. Repeated calls keep scope order. At the same scope, later policies win and earlier interceptors stay outermost.

Configured trees still fit consumers of the original type. Use `satisfies UtilsConfiguration<typeof tree>` to keep literal settings such as required retention in the type.

Type-check a call with selection, conditional input, or local optimistic context. For bounded typed retries, use the [retry recipe](https://ueberbrot.github.io/effect-api-query/guides/retry-queries/).

## Share equivalent decoded values

Keep the default. Refetches of generated query, infinite, and metadata options, and live emissions, reuse the previous reference for equal plain values, `Schema.Class` instances, dates, URLs, bytes, maps, sets, and Effect data types such as `Option`. The comparison follows array positions and replaces a value whose state can be hidden, such as `HashMap`, `HashSet`, `Headers`, `Redacted`, or a class outside `Schema.Class`. The comparison cannot see private state that you add to a `Schema.Class`. `structuralSharing: false` turns it off for one call, a configured scope, or the objects and arrays that a QueryClient fetches; do so for large responses that change on every fetch, and for optimistic code that recognizes a server value by its new reference, because an equal response keeps the optimistic object.

A row used as a `Map` key or a `Set` member keeps its connection to the collection. Equal rows with separate identities stay separate. For cycles or large byte views the cache can take the entire incoming result to preserve links. Use own data fields for links. The comparison cannot see private fields or the results of getters.

The cache takes an incoming record or array with an own getter or setter without calling the accessor. An accessor on an old field still allows equal siblings to be shared. Return plain data fields if you want equal entries to keep their references.

Expect a new reference for dates, URLs, byte arrays, maps, sets, `DateTime`, `Duration`, or `BigDecimal` values with extra own fields. You can freeze a `BigDecimal` before caching it. An equal refetch reuses it when the scale also matches. Byte views over 64 KiB and views with detached buffers also keep the incoming reference. For large files, compare a server revision only if it covers every field of the response.

If application code sets private state on a `Schema.Class` before caching it, implement Effect's `Equal` and `Hash` on the class and compare all fields there. The default comparison then uses it at every depth. For looser rules, such as maps whose order does not matter, set `structuralSharing` to a function `(previous, incoming) => value`. It replaces the default for the whole result. Keep compared data unchanged.

If a `persister` writes the fetched object to the same key before returning it, supply it to the buffered query builder or `configureUtils`. Pass `getNextPageParam` to `infiniteOptions`. Adding either callback after building the options or through QueryClient defaults can make the manual write consume the sharing policy for the fetch.

Metadata envelopes use the same comparison. Fetched envelopes and raw headers stay frozen. Initial, manual, hydrated, and selected values keep their usual ownership. Check references through an observer or `getQueryData`. See [share decoded values](https://ueberbrot.github.io/effect-api-query/guides/share-decoded-values/).

## Write one entity optimistically

Write the optimistic value with the generated exact key, such as `rpc.users.get.queryKey({ input: { id } })`, so `setQueryData` checks it against the cached data type. A filter in `setQueriesData` can match entries of other shapes, so its updater receives `unknown`. Give the mutation TanStack's `scope` with one ID for all writes to the same list: mutations with the same `scope.id` send their requests one after another in start order, while each `onMutate` still runs at once. With one ID per entity, two writes can settle together and neither refetches. A queued edit has not started `mutationFn`, so a Layer-owned `dispose()` would fail it with `UtilsDisposed`; wait for queued edits as in [Switch a Layer-owned tree](#switch-a-layer-owned-tree) first.

In this fragment, `users.rename` takes `{ id, name }` and returns the user, `users.get` reads one user, and `users.list` returns an array of users. Build the options for one user and pass `{ id, name }` to `mutate`.

```ts
const renameUser = (id: number) => {
  const userKey = rpc.users.get.queryKey({ input: { id } });
  const listKey = rpc.users.list.queryKey();
  const mutationKey = rpc.users.rename.mutationKey();
  const isLastWrite = () => queryClient.isMutating({ mutationKey }) === 1;
  return rpc.users.rename.mutationOptions({
    scope: { id: "users.rename" },
    onMutate: async ({ name }) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: userKey }),
        queryClient.cancelQueries({ queryKey: listKey }),
      ]);
      const user = queryClient.getQueryData(userKey);
      const list = queryClient.getQueryData(listKey);
      queryClient.setQueryData(
        userKey,
        (current) => current && { ...current, name }
      );
      queryClient.setQueryData(listKey, (users) =>
        users?.map((entry) => (entry.id === id ? { ...entry, name } : entry))
      );
      return { user, list };
    },
    onError: (_error, _variables, saved) => {
      if (isLastWrite()) {
        queryClient.setQueryData(userKey, saved?.user);
        queryClient.setQueryData(listKey, saved?.list);
      }
    },
    onSettled: async () => {
      if (isLastWrite()) {
        await queryClient.invalidateQueries(rpc.users.queryFilter());
      }
    },
  });
};
```

`onError` restores the saved values and `onSettled` refetches the branch. Both act only for the last pending rename, because a restore or refetch between two writes shows an old value again. A failed name can stay until that refetch finishes, or in an entry without an observer until its next read. Use these options for every rename: `isMutating` counts each pending one. Leave `invalidates` off for this mutation, because it refetches after every success. For creations, deletions, infinite pages, and writes that outlive an owner, use the workflow below.

## Coordinate overlapping optimistic writes

Route each write through this app workflow.

1. Capture the owner and reserve the write in `onMutate` before awaiting anything. Cancel affected reads before publishing.
2. Save affected entities and positions. Keep unrelated entries, pages, and `pageParams`. Give each creation a temporary ID. After a refresh, use current positions for new deletions.
3. Return the original owner's commit, rollback, and settlement actions. Check that owner after every await and before updating the cache.
4. On success, replace only this write's optimistic value. Seed generated keys with the returned identity, such as locale.
5. On failure, remove this write's temporary entry or restore the deleted entity beside surviving neighbors. Preserve later writes and authoritative revisions, even if the data reference matches. Coordinate overlapping deletions of one entity.
6. Reconcile when the last overlapping write settles. Cancel an earlier reconciliation before publishing a new write.

An options update can replace pending callbacks or a mutation function that has yet to start. Capture the original actions in mutation context and remount consumers when owners change. For server ordering or external cache writes, define an app conflict policy.

## Refresh from application events

If an event only makes reads stale, consume the stream with `Stream.runForEach`. For each event, await `queryClient.cancelQueries(filter)` and then call `queryClient.invalidateQueries(filter)`, with `rpc.users.queryFilter({ view: "query" })` as the filter. Without the cancel, an event during a first load is lost. Do not await the invalidation, or one slow refetch delays every later event. If events keep arriving faster than a read finishes, group them with `Stream.groupedWithin` and a window longer than a read. `Stream.debounce` never emits during a steady flow. Invalidate once after a reconnect. Follow the rest of this section when events overlap optimistic writes, need replay, or belong to a query owner.

Map authenticated, decoded events to generated filters. Name both roots if RPC and HTTP share a domain. Capture one owner per consumer Scope. Unregister listeners on closure and check the owner again after awaits.

Queue invalidation during participating writes and flush after settlement. A broad refresh can cover narrower reads. Map Reactivity keys explicitly to Query filters. Reactivity batching for one key does not merge refreshes across keys.

A cursor records local acceptance of an invalidation request. Replay ordered events with duplicate suppression if the server supports it. Otherwise refresh current state and reset the sequence explicitly. See [stream recovery](query-patterns.md#recover-an-application-owned-stream) for reconnect hooks and cursors.

## Replace an owner in order

Put a safe identity in `keyPrefix` for each of tenant, user, backend, session, or permission generation that affects data. Keep credentials out of keys. To replace a Layer-owned tree after logout or a tenant switch, [create the new tree first](#switch-a-layer-owned-tree). To replace a query owner or a ready client, work in this order: capture and unmount the old owner, drain it, release its resources, then create, acquire, and mount the replacement.

Remount consumers even when identity stays the same because hooks can retain the old QueryClient. Guard late commit, rollback, and settlement callbacks.

Accepted commands can finish during retirement. Scope reservations, progress, and cancellation to the verified caller. Reserve the ID before exposing Cancel if it can reach the server before Start. Use an [explicit command operation](https://ueberbrot.github.io/effect-api-query/examples/cancellable-commands/) to stop future server work. Bound status query retries with backoff and offer explicit refresh after exhaustion. Keep polling and mutation settlement from restarting the retry budget for a failed status query. A hanging request or finalizer delays handoff.

Persist only approved DTO views. Include safe owner identity and separate schema and key versions in the saved envelope. Validate it before restoring with newly generated keys. Discard incompatible data. Leave out optimistic values, mutations, errors, credentials, and unrelated entries. Use paired codecs for rich values.

Keep restored directory rows read-only until that view refreshes successfully. Preserve the freshness marker through optimistic edits. If IDs can be reused, submit the displayed record's ID and revision and check both atomically on the server before deleting. Match the same pair in optimistic edits and late selection callbacks.

Finish resource cleanup even if storage fails. Handle disposal rejections from explicit shutdown, pagehide, and HMR.

See [cache filters](https://ueberbrot.github.io/effect-api-query/guides/cache-filters/), [optimistic writes](https://ueberbrot.github.io/effect-api-query/guides/optimistic-writes/), [owner replacement](https://ueberbrot.github.io/effect-api-query/guides/switch-cache-owners/), and [event refresh](https://ueberbrot.github.io/effect-api-query/guides/refresh-from-events/) for complete examples.

### Switch a Layer-owned tree

Replace the tree in this order, so consumers always hold a tree that accepts executions and old mutations can finish while the new screen works:

1. Create the new tree with the new safe identity and a new generation number in `keyPrefix`, or give it its own QueryClient.
2. Switch consumers to the new tree.
3. Wait until `queryClient.isMutating({ mutationKey: previous.key() })` is 0.
4. Await `dispose()` on the old tree.
5. Remove the old entries with `removeQueries({ queryKey: previous.key() })`, or call `clear()` on the old QueryClient.

`AppRpcs` and `protocol` come from [RPC setup](rpc.md). Replace `showTree` with the code that hands the tree to consumers, such as React state or context.

```ts
let generation = 0;

const makeRpc = (tenantId: string) =>
  createRpcQueryUtils(AppRpcs, {
    layer: protocol,
    keyPrefix: ["tenant", tenantId, (generation += 1)],
  });

let current = makeRpc("acme");

const mutationsSettled = async (mutationKey: QueryKey) => {
  const mutations = queryClient.getMutationCache();
  while (queryClient.isMutating({ mutationKey }) > 0) {
    await new Promise<void>((resolve) => {
      const unsubscribe = mutations.subscribe(() => {
        unsubscribe();
        resolve();
      });
    });
  }
};

const switchTenant = async (tenantId: string) => {
  const previous = current;
  current = makeRpc(tenantId);
  showTree(current);
  await mutationsSettled(previous.key());
  await previous.dispose();
  queryClient.removeQueries({ queryKey: previous.key() });
};
```

The generation counter keeps every tree's prefix unique: switching back to a tenant, or switching twice before the first drain ends, would otherwise make step 5 remove the newer tree's entries. Step 3 exists because `dispose()` drains only executions whose `mutationFn` already started. TanStack holds an accepted mutation before that while it queues behind the same `scope.id`, pauses offline, or awaits `onMutate`; disposing first makes it fail with `UtilsDisposed`. `isMutating` counts these as pending, and a mutation paused offline keeps the wait open until it runs. With a separate QueryClient per tree, wait on the old QueryClient without a filter.

For a logout, use an anonymous identity in `keyPrefix`. In React, give the provider subtree a new `key` when the QueryClient changes. A late mutation callback can still write under the old prefix, so guard late callbacks as described above. If each user needs a separate QueryClient, client, and resources, use a [query owner](#opt-in-to-query-owner-setup).

## Compose cache operations in Effect

Import `queryEffects`, `QueryClientService`, and `QueryClientOperationError` from `@ueberbrot/effect-api-query/advanced`. Provide the existing QueryClient as `QueryClientService` with `Effect.provideService` or a Layer. With a query owner, provide `owner.queryClient` and pass utility trees through `owner.trackUtils` so retirement drains query work.

Use `query` or `infiniteQuery` with generated options; hand-written infinite options need `getNextPageParam`. Both apply `select` to the result and cache the decoded data. Set `staleTime: "static"` to reuse existing data. Use `prefetch` or `prefetchInfinite` to warm the cache without surfacing query failures. For the first publication from an open stream, use `streamSnapshot` with an idle, unobserved key.

Pass exact keys to `getData`, `getState`, and `setData`. Write immutably and return `undefined` to skip a write. Use generated or native filters with `isFetching`, `invalidate`, `refetch`, `cancel`, `remove`, and `reset`. These operations keep native QueryClient behavior, including `throwOnError` on refetch.

Inspect `QueryClientOperationError.cause` as `unknown`. `QueryClientOperationError` is a `Data.TaggedError`, so handle it with `Effect.catchTag("QueryClientOperationError", ...)`. It preserves the original failure, including any execution wrapper and full Cause. Shared work can come from another caller, so the wrapper alone cannot prove the current query's declared failure type.

Interrupt the fiber to stop its wait on shared work. Use `cancel` to stop the shared query. Interrupting `streamSnapshot` aborts its exclusive capture and triggers local cleanup. See [query effects](https://ueberbrot.github.io/effect-api-query/guides/query-effects/) for examples.

## Opt in to query owner setup

Use `acquireQueryOwner` from `@ueberbrot/effect-api-query/advanced` to create independent query and mutation caches and register resources. Supplied caches contribute their callback configuration. Await each `setup.acquire(start, release)` in order. Releases run in reverse order, even if setup fails. Use `setup.borrow(value)` when the caller retains ownership.

Call `setup.trackUtils(utils)` or `owner.trackUtils(utils)` once. This tracks the leaf runner, full query functions including stream pulls, and generated mutation functions. Apply `configureUtils` in either order. Use `owner.wrapRunner(runtime)` for custom execution outside the tree, and pass `{ interruptOnRetire: true }` when a custom Effect should interrupt on owner retirement without a caller `AbortSignal`. See [React setup](https://ueberbrot.github.io/effect-api-query/guides/react-query/) and [retirement](https://ueberbrot.github.io/effect-api-query/guides/switch-cache-owners/#opt-in-owner-helper).

Use `owner.runMutation(() => mutation.mutateAsync(input))` to wait for the request and awaited callbacks. `trackUtils` drains an accepted mutation attempt through its interceptors; disposal reports an error that both registrations see once. Use `networkMode: "always"` and `retry: false` for immediate attempts. Offline queues need an app policy. A custom `wrapRunner` call that starts after retirement rejects.

Use `owner.commit` for synchronous late writes and `isActive()` for other side effects. Unmount, dispose, then acquire and mount the replacement. Disposal drains the owner (stops admission, cancels queries, and awaits tracked work), clears caches, and releases acquired resources. Repeated calls share the result. It reports pending failures and attempts all releases. Borrowed resources stay open. A stalled finalizer delays disposal.

For custom work tracked with `runQuery`, forward the native signal. Disposal ignores ordinary interruption of cancelled work. Typed failures and finalizer defects still surface.

## Scoped event consumption

Run `runQueryEvents(owner, source, options, runtime)` from the advanced subpath with your source and optional recovery. Pass a `ManagedRuntime` with no layer acquisition errors, or a `RunPromiseExit` function. Map events to exact updates and filter invalidation. The helper supplies the owner's cache to the source and hooks. It awaits each handler. `onStart` runs before the first pull, and `onExit` receives the Exit after cleanup. Inspect the complete Exit. Admission or runner rejection stays a rejected Promise.

Keep the runner signal-aware and await its finalizers. Retirement stops consumption, backoff, and refresh. Use the original owner's guard for external writes. If refresh starts native queries, use the owner's tracked utilities. See [scoped event consumption](https://ueberbrot.github.io/effect-api-query/guides/scoped-event-cache/).

Recovery advances before downstream handling. A handler failure stops delivery. Earlier writes remain. Persist processing checkpoints under app policy. After replay expiry, return the refreshed snapshot's cursor. Keep bounded event history only if the UI needs it.

## Invalidate queries from Effect Reactivity

Bind Reactivity keys to colocated `queryFilter` results with `bindReactivityInvalidation` from `@ueberbrot/effect-api-query/advanced`. Use the filters from the target utility tree to preserve its key prefix. Provide the cache as `QueryClientService` and the Reactivity service used by the writer. Bind inside the request or browser owner's Scope.

Use the same array key on both sides for exact matches, such as `["users:1"]`. A record like `{ users: [1] }` also matches the group name, so it can trigger other `users` bindings. Use separate Reactivity instances when owners need separate events. Declare `Reactivity.Keys` in application code.

With a query owner, pass `{ isActive: owner.isActive }`. Closing the Scope removes listeners and discards queued work. Use `yield* bridge.flush` to wait for queued and in-flight work. Provide `onError` for native invalidation failures. Invalidation runs during pending mutations, so keep optimistic-write coordination in the app.

See [Reactivity invalidation](https://ueberbrot.github.io/effect-api-query/guides/query-effects/#invalidate-queries-from-effect-reactivity) for the binding example and options.
