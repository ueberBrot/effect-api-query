---
title: Switch Cache Owners
description: Isolate private queries, pending writes, and persisted directory data when an owner changes.
---

If data varies by tenant, user, session, or permissions, include safe values for those identities in the key prefix. Use a new permission generation when access changes. Keep bearer credentials out of keys and storage names. The server still authorizes requests.

## Switch a Layer-owned tree

If only the signed-in user changes and the client reads the token before each request, [reset the queries](/effect-api-query/getting-started/http-quick-start/#change-the-signed-in-user) and keep the tree. Otherwise, replace the tree in this order:

1. Create the new tree. Put the safe identity of the new tenant or user and a new generation number in `keyPrefix`, or give the new tree its own QueryClient.
2. Switch the consumers to the new tree.
3. Wait until the old tree has no pending mutations.
4. Await `dispose()` on the old tree. It interrupts the old queries and waits for the old mutations that already run.
5. Remove the old cache entries.

`protocol` is the Layer from the [RPC quick start](/effect-api-query/getting-started/quick-start/#create-the-utilities). Replace `showTree` with the code that gives the tree to your consumers, such as React state or context. Import the `QueryKey` type from your TanStack Query package.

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

`dispose()` waits only for a mutation whose request already started. TanStack Query can accept a mutation and start its request later. A mutation waits behind an earlier mutation with the same `scope.id`, and a mutation pauses while the device is offline. If you dispose of the tree before these mutations start, they fail with `UtilsDisposed`. So `mutationsSettled` waits until `queryClient.isMutating` finds no pending mutation under the old prefix. A paused mutation keeps the switch waiting until the device is online again and the mutation finishes.

Create the new tree first, so consumers always have a tree that accepts executions. If you dispose of the old tree first, a render in between starts queries on a disposed tree. Those queries fail with `UtilsDisposed`. The new order also lets an old mutation finish while the new screen already works.

The generation number gives every tree its own prefix, even when the user switches back to the same tenant. So step 5 never removes the entries of a newer tree. `previous.key()` matches only the entries under the old prefix. If the new tree has its own QueryClient, wait for the mutations of the old QueryClient, and call `clear()` on it instead. In React, give the provider subtree a new `key` when the QueryClient changes. A late mutation callback can still write under the old prefix, so guard it as in [capture one owner](#capture-one-owner).

For a logout, use the same steps with an anonymous identity in `keyPrefix`. If each user needs a separate QueryClient, client, and resources, use the [query owner helper](#opt-in-owner-helper).

## Capture one owner

Capture the app returned by [`startViteReactApplication(options)`](https://github.com/ueberBrot/effect-api-query/blob/main/examples/vite-react/src/lib/application.ts), its utility trees, and its QueryClient.

```ts
const owner = application;
const { queryClient, rpcQuery: rpc, httpQuery: http } = owner;
```

Both factories use `ownerKeyPrefix(identity)` from the [owner-cache module](https://github.com/ueberBrot/effect-api-query/blob/main/examples/vite-react/src/lib/owner-cache.ts). The app acquires the clients, restores saved directory data, and exposes the owner's write guards. Keep its Scope and runtime alive until its work settles.

Use the captured owner's guard for cache updates and invalidation.

```ts
const invalidateUsers = async () => {
  if (!owner.isActive()) {
    return;
  }
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: rpc.users.key() }),
    queryClient.invalidateQueries({ queryKey: http.users.key() }),
  ]);
};
```

```ts
const createUser = rpc.users.create.mutationOptions({
  onSuccess: async (user) => {
    if (!owner.isActive()) {
      return;
    }
    queryClient.setQueryData(
      rpc.users.get.queryKey({ input: { id: user.id, locale: user.locale } }),
      user
    );
    await invalidateUsers();
  },
  onSettled: invalidateUsers,
});
```

The success callback checks the original owner before seeding a query. Use the same guard after each `await`, including rollback and settlement. A late callback must use the owner it captured when the mutation began.

## Replace the consumer boundary

In the [Vite app](https://github.com/ueberBrot/effect-api-query/blob/main/examples/vite-react/src/lib/application.ts), capture `previous`, unmount its consumers, and await `previous.dispose()`. Then start and render the replacement. If acquisition fails, report the error from the app boundary. The previous owner stays inactive. Use the same sequence when reconnecting with unchanged identity.

[ViteReactExample](https://github.com/ueberBrot/effect-api-query/blob/main/examples/vite-react/src/app.tsx) remounts consumers with a new React component key whenever the QueryClient changes. Existing hooks can keep their original cache if you only pass a new client to the provider. The React key is independent of query and storage keys.

MutationObserver can replace callbacks on a pending mutation. Capture the original owner in mutation context and remount the observer during the handoff.

Retirement marks the owner inactive and removes its saved snapshot. It cancels queries, drains local stream cleanup and accepted mutation requests, clears caches, then releases the HTTP runtime and RPC Scope. Wait for local cleanup before creating replacements. `cancelQueries()` can settle before finalizers finish. Wait for a separate server acknowledgement if you need one.

The example sets `networkMode: 'always'` and `retry: false` as mutation defaults to start writes immediately. Its trees are registered with `trackUtils`, so each generated `mutationFn` is tracked once it starts and rejects after retirement. Do not wrap it in another tracker. Accepted server writes can still finish. Keep guards in `onSuccess` and `onSettled` because callbacks can run after the request drain.

A hanging request or finalizer delays the handoff. Define an explicit shutdown policy before using serial or paused mutation queues.

## Restore a directory snapshot

Pass approved Storage through `directoryStorage`. The browser example uses sessionStorage. `persistDirectory()` stores only RPC and HTTP `users.list` arrays of `{ id: number, revision: string, name: string, locale: string }`. A pending write removes the snapshot so it cannot restore optimistic state after reload.

The storage name includes the safe owner tuple. The snapshot repeats it with `schemaVersion: 2` and `keyVersion: 1`. The app validates identity, versions, and all entries before deriving current cache keys. It removes incompatible data before writing to the cache and reads only the current owner's storage slot.

Bump the schema version if DTO meaning changes. Bump the key version if the persisted view's key changes.

Restored values use `dataUpdatedAt: 0` so ordinary queries refetch them. Each directory allows deletions after its own first successful refresh. Optimistic cache edits preserve the timestamp. Both transports send the displayed record's ID and revision, and the shared store matches them in the same update that removes the record. This also protects against a record being replaced after a successful refresh. Use a paired [hydration codec](/effect-api-query/guides/hydrate-unary-data/) if you need class methods.

By default, disposal and owner switches erase persistence. The `pagehide` callback uses `dispose({ discardPersistence: false })` to save a settled directory before retiring the owner. Persistence calls from a retired owner do nothing. Disposal reports storage errors after cleanup. The pagehide and HMR callbacks report cleanup rejections to the console.

## Opt-in owner helper

Import `acquireQueryOwner` from `@ueberbrot/effect-api-query/advanced`. Use it to register resources and wait for work at disposal. Each call creates a QueryClient with its own query and mutation caches. If you pass a cache in the configuration, the owner copies its callbacks into a fresh cache. See the [React owner example](/effect-api-query/guides/react-query/#per-user-caches-and-owner-swaps) for acquisition, tracking, and the provider.

Await each `setup.acquire(start, release)` in order. Release handlers run once in reverse order, including after a later acquisition fails. With `setup.borrow(value)`, your app remains responsible for release. Finish acquiring resources during setup. Effect Scope still manages resources inside an acquired runtime or client.

`dispose()` marks the owner inactive immediately. Repeated calls share its promise. It aborts registered runners, cancels native queries, waits for registered work, clears caches, then releases acquired resources. Call `setup.trackUtils(utils)` during setup or `owner.trackUtils(utils)` afterward. It tracks the leaf runtime, the full query including stream cleanup, and the generated mutation function. You can apply `configureUtils` before or after tracking. The runner must honor the signal and await local finalizers. Work without a signal is drained without interruption.

Track the full native promise with `owner.runMutation(() => mutation.mutateAsync(input))` or `owner.runMutation(() => observer.mutate(input))`. The owner registers the work before it calls the function. Both happen synchronously. Disposal waits for the request and awaited callbacks. Track only `mutationFn` if you intend to drain only that attempt. Use `networkMode: "always"` and `retry: false` for immediate attempts. An attempt that starts after retirement rejects even if its outer callback is already accepted. A drained mutation can still fail.

Use `owner.commit(cache => { /* synchronous cache update */ })` for late cache writes. It targets the original cache and skips retired owners. Use `isActive()` for invalidation, persistence, and other side effects. Keep detached work guarded as well. Remount providers on replacement and include safe user or tenant identity in keys and storage.

Disposal reports pending Promise failures and non-interruption-only Effect Causes observed while draining. It reports each failure once, even when `owner.runMutation` wraps a tracked `mutationFn` that fails with the same error. Original callers also receive their failures. Already settled failures are not replayed. Releases run even if the drain fails. Release failures are collected in an AggregateError, including with a startup failure. A repeated disposal returns the original failure. A stalled promise or finalizer can delay cleanup indefinitely.

For server work, use an [explicit cancellation protocol](/effect-api-query/guides/cancellation/#request-server-cancellation-explicitly). Wait for an application acknowledgement if you need remote completion. You can also let a [Layer-owned tree](/effect-api-query/concepts/client-lifecycle/#let-the-tree-own-the-client) manage the client, or manage the client lifetime yourself with a ready client.

Pass the native query signal to `runQuery` so disposal can ignore ordinary interruption of the cancelled query. Include the HTTP metadata view if the owner uses it. Typed failures and finalizer defects still surface.
