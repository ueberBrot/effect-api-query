# effect-api-query

## 0.14.0

### Minor Changes

- [#347](https://github.com/ueberBrot/effect-api-query/pull/347) [`8c3cd80`](https://github.com/ueberBrot/effect-api-query/commit/8c3cd80a2d11cd546d8e1d2900fa4cf1a0a6b2a7) - Upgrade to TypeScript 6.0.3 or newer before updating. TypeScript 5.9 is no longer supported.

### Patch Changes

- [#368](https://github.com/ueberBrot/effect-api-query/pull/368) [`68e80f7`](https://github.com/ueberBrot/effect-api-query/commit/68e80f73b5f36e5704626ffba2db6ab10f68c725) - After a failed client build, `dispose()` now waits for every Layer still closing before it reports the first release failure. This keeps resources from outliving a rejected disposal during a rebuild.

- [#374](https://github.com/ueberBrot/effect-api-query/pull/374) [`bebc525`](https://github.com/ueberBrot/effect-api-query/commit/bebc5258bcda7df69a12df5bfa2e046133e921d1) - Cancelling a stream snapshot now stops a persister from starting a delayed query with its own signal. The snapshot can finish cleanup without waiting for a query that started after cancellation.

- [#377](https://github.com/ueberBrot/effect-api-query/pull/377) [`0e472fe`](https://github.com/ueberBrot/effect-api-query/commit/0e472fe625d3a195c6a8523541cf2f5073e7b868) - A stream snapshot now rejects calls to a persister's saved query function once that persister attempt has finished. A delayed call can no longer overwrite restored data or turn a failed snapshot into a successful cache entry.

- [#399](https://github.com/ueberBrot/effect-api-query/pull/399) [`6fea13a`](https://github.com/ueberBrot/effect-api-query/commit/6fea13ab7be6840d7697c00a32bfd05328c10bd5) - Fix refetches that failed when the cache compared two frozen `BigDecimal` values. The cache now compares the coefficient and scale without writing to either value. It also keeps incoming `BigDecimal`, `Duration`, and `DateTime` values with extra own properties so that changes to those fields stay visible.

- [#363](https://github.com/ueberBrot/effect-api-query/pull/363) [`bc81b4c`](https://github.com/ueberBrot/effect-api-query/commit/bc81b4ce938fd86e526cf3a095fd29bb3b2fe4a2) - Accumulated streams now copy only the values retained by `maxChunks` when publishing a batch. This avoids copying discarded history when an application seeds a large cache entry or a batch exceeds the limit.

- [#380](https://github.com/ueberBrot/effect-api-query/pull/380) [`54f2f6e`](https://github.com/ueberBrot/effect-api-query/commit/54f2f6e11ca5e2f8dfb7a89b0c4eddfc833811c8) - When a Reactivity filter starts multiple refetches with `throwOnError: true`, `bridge.flush` now waits for the remaining refetches after the first failure. The original error still reaches `onError` immediately.

- [#348](https://github.com/ueberBrot/effect-api-query/pull/348) [`fc74d45`](https://github.com/ueberBrot/effect-api-query/commit/fc74d45fd4149d3115088996106fc952cc777dec) - Check the stored query key before applying an exact generated filter. A custom QueryClient hash collision can no longer make `queryFilter` or `createQueryFilter` select a different input or namespace.

- [#347](https://github.com/ueberBrot/effect-api-query/pull/347) [`8c3cd80`](https://github.com/ueberBrot/effect-api-query/commit/8c3cd80a2d11cd546d8e1d2900fa4cf1a0a6b2a7) - Concurrent queries now respect each QueryClient's sharing policy even when both receive the same object. Refetches also replace arrays whose symbol or non-enumerable properties changed.

- [#416](https://github.com/ueberBrot/effect-api-query/pull/416) [`b27509a`](https://github.com/ueberBrot/effect-api-query/commit/b27509ab0ddaea8ebb814535d2799339e237f4fb) - Give each HTTP `EndpointPathCollision` error its own copy of the conflicting path. Editing that array in JavaScript can no longer change another error or cause a later call to `createHttpApiQueryUtils` to accept the same invalid contract.

- [#398](https://github.com/ueberBrot/effect-api-query/pull/398) [`75c4a81`](https://github.com/ueberBrot/effect-api-query/commit/75c4a8117412b7382cc3a3688520dc980042f064) - Preserve extra fields on URLs and byte arrays after a refetch. The cache now uses the incoming built-in value when it has custom properties, including getters that shadow native members. Byte views with detached buffers or more than 64 KiB also keep the incoming reference to avoid enumerating a key per byte on large responses.

- [#402](https://github.com/ueberBrot/effect-api-query/pull/402) [`0f37640`](https://github.com/ueberBrot/effect-api-query/commit/0f3764004ec2ddc0eb50faac1262de645fe7cb88) - Keep shared references and cycles intact when generated queries reuse decoded results. If a row doubles as a Map key or a Set member, a refetch now preserves the incoming lookup result even when two rows have identical fields. The cache can take the whole incoming result when partial reuse would break a link.

- [#388](https://github.com/ueberBrot/effect-api-query/pull/388) [`c90b876`](https://github.com/ueberBrot/effect-api-query/commit/c90b8762023de38a8014d9361c99fe38e704ef14) - Preserve `data`, `status` and `headers` in HTTP metadata snapshots when an interceptor or a custom `structuralSharing` function returns inherited or non-enumerable fields. The snapshot keeps the decoded body and copies the headers without freezing the caller's objects.

- [#394](https://github.com/ueberBrot/effect-api-query/pull/394) [`d2f2d4c`](https://github.com/ueberBrot/effect-api-query/commit/d2f2d4ce21a372a674453521822d6a8099899e59) - Keep the QueryClient sharing policy for the completed fetch when a `persister` or `getNextPageParam` callback writes the same object to the cache. Pass the callbacks to the query builder or configure the persister with `configureUtils` so the builder can protect these writes.

- [#408](https://github.com/ueberBrot/effect-api-query/pull/408) [`d15a852`](https://github.com/ueberBrot/effect-api-query/commit/d15a8521aba6ffe95ae052fd372f345cb6e85dd1) - Reject `skipToken` and prepared input handles as mutation variables, page mapper results, and inputs to `prepareInput`. `call`, `effect`, and `toStream` also reject `skipToken`. Previously a permissive payload schema could let these values reach the client. Pass raw input for writes and pages, and pause a query with `input: skipToken` on its options.

- [#392](https://github.com/ueberBrot/effect-api-query/pull/392) [`fde7dd2`](https://github.com/ueberBrot/effect-api-query/commit/fde7dd2ecee6e64ee3a209c54cdbe5e1ee0c19a0) - Keep `setQueryData` independent of the QueryClient's fetch-time `structuralSharing` default when an application reuses an object from a cancelled request, a failed or evicted page, or a direct call to `queryFn`. A manual write while the next page loads also leaves the policy available for the completed fetch.

- [#371](https://github.com/ueberBrot/effect-api-query/pull/371) [`a3f8d09`](https://github.com/ueberBrot/effect-api-query/commit/a3f8d090be45d85d95dacff1525c759d226aef6b) - `fetchStreamSnapshot` now calls `select` once per captured publication, including `NaN`. If the selector throws, the snapshot rejects with that original error.

- [#367](https://github.com/ueberBrot/effect-api-query/pull/367) [`18ccee6`](https://github.com/ueberBrot/effect-api-query/commit/18ccee618be8ea9beab6ccbd0f106fa47ae9f030) - All callers of `dispose()` on a Layer-owned utility tree now receive the same release error, even when a query's interruption handler calls `dispose()` again before the first call returns.

- [#401](https://github.com/ueberBrot/effect-api-query/pull/401) [`44a2921`](https://github.com/ueberBrot/effect-api-query/commit/44a2921dc61e7c69ad81dc7e32a018806f29029c) - Keep incoming records and arrays with own getters or setters when comparing query data. Refetching a value with a throwing getter no longer turns a successful response into a cache error. Unchanged ordinary entries still share references, including entries beside fields named `__proto__` or `constructor`.

## 0.13.0

### Minor Changes

- [#330](https://github.com/ueberBrot/effect-api-query/pull/330) [`281da5c`](https://github.com/ueberBrot/effect-api-query/commit/281da5c908d8bf8992b76e5979c446ac33a40824) - Setup errors name the real cause: a factory call with an incomplete Layer reports the missing service, and `createContractHydrationRegistry` lists every operation that needs an override or opt-out at once. **Breaking:** a factory call with explicit type arguments now takes them in another order, so let TypeScript infer them.

- [#319](https://github.com/ueberBrot/effect-api-query/pull/319) [`c4e4460`](https://github.com/ueberBrot/effect-api-query/commit/c4e4460bfe3e559a38f0637546cf5c88cca2e464) - **Breaking:** an HTTP request part with a name in `HttpApi.RedactedNames` now also needs a key encoder if it is or contains an empty struct or a recursive Schema, even if you send no secret. Conflicting header names fail with `RequestEncodingFailed`, and a class instance in a header can have `undefined` members.

- [#316](https://github.com/ueberBrot/effect-api-query/pull/316) [`d14b7d2`](https://github.com/ueberBrot/effect-api-query/commit/d14b7d23c680603f4af56c9e9c2bf44a81fc1606) - **Breaking:** a live query keeps its last value during a retry, refetch, or remount until the stream emits again. Show a reconnect with `failureCount > 0`, or call `queryClient.resetQueries` to clear the value first.

- [#315](https://github.com/ueberBrot/effect-api-query/pull/315) [`d119af6`](https://github.com/ueberBrot/effect-api-query/commit/d119af6452913c82836d50a3339f9694c09505c5) - **Breaking:** `findDeclaredError` and `matchDeclaredError` are gone. Read the failure with `getDeclaredError(error)` and check its `_tag`.

- [#322](https://github.com/ueberBrot/effect-api-query/pull/322) [`9b30dd8`](https://github.com/ueberBrot/effect-api-query/commit/9b30dd8ab4fb65696d944bdfe48f54bcc1d10ead) - A project that emits declarations can export leaves and `mutationOptions()`. **Breaking:** an RPC infinite query can now fail with `EffectRpcQueryKeyError`, so handle it, and an HTTP leaf no longer fits `Record<string, unknown>`, so pass `{ ...leaf }` there.

- [#318](https://github.com/ueberBrot/effect-api-query/pull/318) [`bb6d63a`](https://github.com/ueberBrot/effect-api-query/commit/bb6d63a68bbfc16da1b5f223186908f0b566dd20) - **Breaking:** a custom runner now runs a whole stream fetch, so it must forward `signal`, and its timeouts, retries and limits cover the whole stream. Do not call a stream `queryFn` yourself; use `toStream()`.

- [#308](https://github.com/ueberBrot/effect-api-query/pull/308) [`6d79832`](https://github.com/ueberBrot/effect-api-query/commit/6d79832bb6c3cfa3c95d781b10c3995f7a6ac06c) - **Breaking:** path parameters listed in `HttpApi.RedactedNames` no longer enter query keys and dehydrated state in plain text. For an endpoint with such a parameter, the factory throws `MissingKeyEncoder` until you add an encoder, even if you only use its mutation: `keyEncoders: { orders: { read: ({ params }) => hash(params.token) } }`.

- [#324](https://github.com/ueberBrot/effect-api-query/pull/324) [`0947359`](https://github.com/ueberBrot/effect-api-query/commit/0947359ef2e1a94806610c12a783c92ba20c1dbb) - **Breaking:** `consumeEvents` is gone; use `Stream.runForEach(source, onEvent)`, with `Stream.onStart` and `Effect.onExit` for the old hooks. `ConsumeEventsOptions` is now `QueryEventsOptions`.

- [#315](https://github.com/ueberBrot/effect-api-query/pull/315) [`d119af6`](https://github.com/ueberBrot/effect-api-query/commit/d119af6452913c82836d50a3339f9694c09505c5) - **Breaking:** `defineRpcPolicy` and `defineHttpApiPolicy` are gone. Pass the policy map to `configureUtils`, or check it with `satisfies UtilsConfiguration<typeof rpc>`.

- [#315](https://github.com/ueberBrot/effect-api-query/pull/315) [`d119af6`](https://github.com/ueberBrot/effect-api-query/commit/d119af6452913c82836d50a3339f9694c09505c5) - **Breaking:** `createQueryDescriptor`, `QueryDescriptorError`, and their types are gone. Return the input from the loader and pass it to the builder: `rpc.read.queryOptions({ input: Route.useLoaderData() })`. A descriptor also rejected input from another contract version, so check a stored input yourself.

- [#321](https://github.com/ueberBrot/effect-api-query/pull/321) [`71ed68d`](https://github.com/ueberBrot/effect-api-query/commit/71ed68d38c600a6691e2578e1ea88fef53379b4e) - **Breaking:** `schemaStructuralSharing` and `SchemaStructuralSharingOptions` are gone. Remove the `structuralSharing` setting that used it, because the default already keeps equal decoded values; for private fields or looser rules, see [Share Decoded Values](https://ueberbrot.github.io/effect-api-query/guides/share-decoded-values/).

- [#324](https://github.com/ueberBrot/effect-api-query/pull/324) [`0947359`](https://github.com/ueberBrot/effect-api-query/commit/0947359ef2e1a94806610c12a783c92ba20c1dbb) - **Breaking:** `recoverStream` now counts retries since the last accepted event, so keep your own count to cap all reconnects of a feed. It also ends at once on a configuration error, such as `UtilsDisposed`.

- [#328](https://github.com/ueberBrot/effect-api-query/pull/328) [`0ff3f46`](https://github.com/ueberBrot/effect-api-query/commit/0ff3f46a9c350ac60e9aa9f63c6ac2b2f9ed7186) - `retryExecutionError()` no longer retries a request after `withRetryAfter()` gave up on it. If the server keeps answering with `Retry-After`, a query now sends four requests instead of 16.

- [#327](https://github.com/ueberBrot/effect-api-query/pull/327) [`d0b3a95`](https://github.com/ueberBrot/effect-api-query/commit/d0b3a95573b07e11cf56e2b4da178383052ef8b8) - Streaming operations have `toStream()`, which returns the client's decoded Effect Stream for programs that do not cache it. **Breaking:** a path segment named `toStream` is now reserved, so rename an operation or group that uses it.

### Patch Changes

- [#317](https://github.com/ueberBrot/effect-api-query/pull/317) [`7789d7f`](https://github.com/ueberBrot/effect-api-query/commit/7789d7f59e7e5630760a38fa8d6aff392b0dffbe) - If a query is cancelled while an interceptor waits, `next` now rejects with the abort reason of the query and runs no further interceptor. Before, it rejected with an execution error or, for a stream, resolved.

- [#309](https://github.com/ueberBrot/effect-api-query/pull/309) [`fc16b47`](https://github.com/ueberBrot/effect-api-query/commit/fc16b47aeded811bba0239fc0a0f514584a5c372) - An interceptor that waits before it calls `next` no longer keeps a cancelled query running, and a cancelled streamed run no longer clears data. A foreign query with a constant or throwing key hash no longer breaks stream publication.

- [#341](https://github.com/ueberBrot/effect-api-query/pull/341) [`4732a6a`](https://github.com/ueberBrot/effect-api-query/commit/4732a6a0f31155ad3919ce9863fe7ab3d641581b) - A `streamedOptions` query sets `failureCount` back to zero when a retry delivers its first batch. Before, the count stayed until the stream ended, and `refetchMode: "reset"` cleared it before the retry delivered anything.

- [#311](https://github.com/ueberBrot/effect-api-query/pull/311) [`e554ee3`](https://github.com/ueberBrot/effect-api-query/commit/e554ee3bf8bb3c30ad50b93ba207336c401be617) - `configureUtils` now merges a `paths` entry with a later policy for the same leaf, and `queryFilter` throws when its `input` cannot narrow the filter, instead of matching every input. Setup now also accepts an `undefined` policy path or encoder group and a tree without operations in `trackUtils`.

- [#311](https://github.com/ueberBrot/effect-api-query/pull/311) [`e554ee3`](https://github.com/ueberBrot/effect-api-query/commit/e554ee3bf8bb3c30ad50b93ba207336c401be617) - `retry: retryExecutionError()` now type-checks on a tree or branch, `getDeclaredError` infers the errors of a stream leaf, and `effect()` on a Layer-owned HTTP tree no longer asks for services that the Layer provides. TypeScript also asks for the key encoder that the factory already needs for a `Redacted` value in a `ReadonlyMap` or `ReadonlySet`.

- [#309](https://github.com/ueberBrot/effect-api-query/pull/309) [`fc16b47`](https://github.com/ueberBrot/effect-api-query/commit/fc16b47aeded811bba0239fc0a0f514584a5c372) - `dispose` now waits up to 5 seconds, or your `timeoutMs`, for the finalizers of interrupted queries and streams before it releases the Layer. A call with an already aborted signal no longer starts the request.

- [#329](https://github.com/ueberBrot/effect-api-query/pull/329) [`37595d8`](https://github.com/ueberBrot/effect-api-query/commit/37595d829d6e939e97e7293dc16d4fc5d4571239) - `dispose()` on a Layer-owned tree waits for a mutation that is still in an async interceptor, if the client was already built and the interceptor does not use the same tree. Before, the mutation failed with `UtilsDisposed` and the write was lost.

- [#330](https://github.com/ueberBrot/effect-api-query/pull/330) [`281da5c`](https://github.com/ueberBrot/effect-api-query/commit/281da5c908d8bf8992b76e5979c446ac33a40824) - A project that emits declarations can export functions that return generated query options. Before, TypeScript reported TS2742.

- [#311](https://github.com/ueberBrot/effect-api-query/pull/311) [`e554ee3`](https://github.com/ueberBrot/effect-api-query/commit/e554ee3bf8bb3c30ad50b93ba207336c401be617) - Contract hydration now restores unions nested in `Schema.UndefinedOr`, structs with a union index signature, and classes with their own fields inside a union without loss. Recursive unions no longer take exponential time to dehydrate if their members differ early, such as in a tag.

- [#317](https://github.com/ueberBrot/effect-api-query/pull/317) [`7789d7f`](https://github.com/ueberBrot/effect-api-query/commit/7789d7f59e7e5630760a38fa8d6aff392b0dffbe) - If you copy a fetched value into another `QueryClient` with `setQueryData`, the `structuralSharing` function of the first client no longer runs.

- [#323](https://github.com/ueberBrot/effect-api-query/pull/323) [`dea90b3`](https://github.com/ueberBrot/effect-api-query/commit/dea90b306744232730cf7e6b1714a777de942b10) - TypeScript now asks for a key encoder for a `Redacted` value in a `HashMap`, `HashSet`, or `Chunk`, which the factory already rejects without one. HTTP endpoints with `payload: Schema.Any` no longer disappear from the tree type.

- [#308](https://github.com/ueberBrot/effect-api-query/pull/308) [`6d79832`](https://github.com/ueberBrot/effect-api-query/commit/6d79832bb6c3cfa3c95d781b10c3995f7a6ac06c) - `retryExecutionError()` now also retries queries and streams that lose the connection while the response arrives, and gateway pages on a status with a declared error. Set `retry: false` on a stream with `refetchMode: "append"` if the server replays its history.

- [#311](https://github.com/ueberBrot/effect-api-query/pull/311) [`e554ee3`](https://github.com/ueberBrot/effect-api-query/commit/e554ee3bf8bb3c30ad50b93ba207336c401be617) - RPC keys now leave out object members that the payload Schema encodes as `undefined`. Before, such a payload was rejected with `InvalidKeyValue`.

- [#309](https://github.com/ueberBrot/effect-api-query/pull/309) [`fc16b47`](https://github.com/ueberBrot/effect-api-query/commit/fc16b47aeded811bba0239fc0a0f514584a5c372) - `fetchStreamSnapshot` now only cancels the fetch it started, so a refetch that follows it runs normally. It no longer starts the query function after an abort or a timeout, and no longer causes an unhandled rejection.

## 0.12.0

### Minor Changes

- [#295](https://github.com/ueberBrot/effect-api-query/pull/295) [`fc86233`](https://github.com/ueberBrot/effect-api-query/commit/fc862332cfa9da21c71428a7b1eb8ce71c1c6c24) - Declare which queries a mutation invalidates. The mutation does not wait for the refetches.

  ```ts
  configureUtils(rpc.users.create, {
    mutation: { invalidates: [rpc.users] },
  });
  ```

- [#295](https://github.com/ueberBrot/effect-api-query/pull/295) [`fc86233`](https://github.com/ueberBrot/effect-api-query/commit/fc862332cfa9da21c71428a7b1eb8ce71c1c6c24) - Add `withRetryAfter()` for the HTTP client Layer. After a 429 or 503 response with a `Retry-After` header, the client waits as long as the server asks and sends the request again. By default, it retries three times and waits at most 30 seconds each time.

  ```ts
  FetchHttpClient.layer.pipe(withRetryAfter());
  ```

- [#295](https://github.com/ueberBrot/effect-api-query/pull/295) [`fc86233`](https://github.com/ueberBrot/effect-api-query/commit/fc862332cfa9da21c71428a7b1eb8ce71c1c6c24) - Add `HydrateQueries` to `@ueberbrot/effect-api-query/react`. It restores a `dehydrateQueries` snapshot before its children render:

  ```tsx
  <HydrateQueries registry={registry} state={state}>
    <UserCard id={id} />
  </HydrateQueries>
  ```

- [#295](https://github.com/ueberBrot/effect-api-query/pull/295) [`fc86233`](https://github.com/ueberBrot/effect-api-query/commit/fc862332cfa9da21c71428a7b1eb8ce71c1c6c24) - Keep cached `Date`, `Schema.Class`, `Option`, and other decoded values when a refetch returns equal data. Components that select an unchanged value no longer render again.

  An equal refetch no longer creates new object references. If your code relies on them, or a `Schema.Class` has private state, see [Share Decoded Values](https://ueberbrot.github.io/effect-api-query/guides/share-decoded-values/). Set `structuralSharing: false` to turn it off.

### Patch Changes

- [#295](https://github.com/ueberBrot/effect-api-query/pull/295) [`fc86233`](https://github.com/ueberBrot/effect-api-query/commit/fc862332cfa9da21c71428a7b1eb8ce71c1c6c24) - Cover decoded-value sharing, `HydrateQueries`, `invalidates`, `withRetryAfter`, and query tests in the shipped agent skill.

- [#293](https://github.com/ueberBrot/effect-api-query/pull/293) [`3552ba9`](https://github.com/ueberBrot/effect-api-query/commit/3552ba94c499b179314534bf013be1aa4cb730e6) - Fix `dispose()` on a query owner, which rejected with `Query owner is retired` while a tracked query waited in an interceptor.

- [#293](https://github.com/ueberBrot/effect-api-query/pull/293) [`3552ba9`](https://github.com/ueberBrot/effect-api-query/commit/3552ba94c499b179314534bf013be1aa4cb730e6) - Correct the signed-out example in the shipped agent skill. It now uses `enabled: false`, because an operation without input rejects `skipToken`.

- [#293](https://github.com/ueberBrot/effect-api-query/pull/293) [`3552ba9`](https://github.com/ueberBrot/effect-api-query/commit/3552ba94c499b179314534bf013be1aa4cb730e6) - Show HTTP errors as `EffectHttpApiQueryError<...>` in editor hovers and compiler messages, not as an internal type named `Failure<...>`.

- [#293](https://github.com/ueberBrot/effect-api-query/pull/293) [`3552ba9`](https://github.com/ueberBrot/effect-api-query/commit/3552ba94c499b179314534bf013be1aa4cb730e6) - Build a Layer again after every failed build, also when all callers aborted or the build interrupted itself.

- [#293](https://github.com/ueberBrot/effect-api-query/pull/293) [`3552ba9`](https://github.com/ueberBrot/effect-api-query/commit/3552ba94c499b179314534bf013be1aa4cb730e6) - Remove the setup steps for this repository's demo apps from the shipped agent skill.

## 0.11.2

### Patch Changes

- [#287](https://github.com/ueberBrot/effect-api-query/pull/287) [`b733249`](https://github.com/ueberBrot/effect-api-query/commit/b733249a4c9ec96e4b6b0209e85a45fd21cac1a5) - Load faster in Node. The package now imports each Effect module from its own path instead of the `effect`, `effect/http`, `effect/http-api`, and `effect/rpc` barrels. An application that also avoids those barrels loads fewer Effect files at startup. Bundle size does not change.

## 0.11.1

### Patch Changes

- [#285](https://github.com/ueberBrot/effect-api-query/pull/285) [`3529ed0`](https://github.com/ueberBrot/effect-api-query/commit/3529ed0e90219d81092ea20f9108fdf32263271e) - Speed up branch and root query filters and hydration registries by matching generated view keys without serializing each cache entry's prefix.

## 0.11.0

### Minor Changes

- [#282](https://github.com/ueberBrot/effect-api-query/pull/282) [`02e6615`](https://github.com/ueberBrot/effect-api-query/commit/02e6615ef9a9dae3948e23f6cbf5908c6593f405) - Layer-owned utility trees and their configured copies implement `Symbol.asyncDispose`, so `await using rpc = createRpcQueryUtils(contract, { layer })` calls `dispose()` when the scope exits.

- [#282](https://github.com/ueberBrot/effect-api-query/pull/282) [`02e6615`](https://github.com/ueberBrot/effect-api-query/commit/02e6615ef9a9dae3948e23f6cbf5908c6593f405) - Streamed keys no longer include `publicationMaxWaitMs` when the effective `publicationBatchSize` is one. A batch size of one publishes every event immediately, so the deadline has no effect, and options that differ only by it now share one cache entry. Leaf filters and configured defaults follow the same key.

  Discard persisted TanStack caches and serialized SSR state that contain streamed keys with a deadline and a batch size of one, or upgrade their storage version or buster. Deploy matching versions on both sides of SSR.

- [#282](https://github.com/ueberBrot/effect-api-query/pull/282) [`02e6615`](https://github.com/ueberBrot/effect-api-query/commit/02e6615ef9a9dae3948e23f6cbf5908c6593f405) - `dispose()` on a Layer-owned utility tree now interrupts running queries and streams and waits for in-flight mutations and direct calls before it closes the runtime. Pass `dispose({ timeoutMs })` to interrupt mutations and calls that are still running after that many milliseconds. `timeoutMs` accepts 0 to 2147483647 or `Infinity`, which means no limit; other values reject with a `TypeError`. The deadline only starts the interruption, so finalizers and Layer release can make `dispose` take longer.

- [#282](https://github.com/ueberBrot/effect-api-query/pull/282) [`02e6615`](https://github.com/ueberBrot/effect-api-query/commit/02e6615ef9a9dae3948e23f6cbf5908c6593f405) - Require Effect `>=4.2.0 <4.3.0`.

- [#282](https://github.com/ueberBrot/effect-api-query/pull/282) [`02e6615`](https://github.com/ueberBrot/effect-api-query/commit/02e6615ef9a9dae3948e23f6cbf5908c6593f405) - Like Query Core, `queryEffects.infiniteQuery` and `queryEffects.prefetchInfinite` now require `getNextPageParam`.

- [#282](https://github.com/ueberBrot/effect-api-query/pull/282) [`02e6615`](https://github.com/ueberBrot/effect-api-query/commit/02e6615ef9a9dae3948e23f6cbf5908c6593f405) - Require TanStack Query Core `>=5.108.4 <6` and, for the `./react` subpath, React Query `>=5.108.4 <6`.

- [#282](https://github.com/ueberBrot/effect-api-query/pull/282) [`02e6615`](https://github.com/ueberBrot/effect-api-query/commit/02e6615ef9a9dae3948e23f6cbf5908c6593f405) - Add `isRetryableFailure`, which accepts RPC and HTTP transport failures, timeouts such as a `Cause.TimeoutError` from `Effect.timeout`, and HTTP 408, 429, 500, 502, 503, and 504 responses, like Effect's `HttpClient.isTransientError` and `HttpClient.isTransientResponse`. It rejects declared errors, defects, and other statuses, such as 501. RPC over HTTP reports a gateway error page as an `RpcClientDefect`; add `HttpClient.filterStatusOk` to the protocol's HTTP client to retry it. `retryExecutionError()` now uses it when you omit `shouldRetry`, so `retry: retryExecutionError()` retries only transient failures, up to three times.

- [#282](https://github.com/ueberBrot/effect-api-query/pull/282) [`02e6615`](https://github.com/ueberBrot/effect-api-query/commit/02e6615ef9a9dae3948e23f6cbf5908c6593f405) - `createHttpApiQueryUtils` now checks a ready client when it builds the tree, as `createRpcQueryUtils` does. A client that is not an object, or that lacks a function for a generated endpoint, throws `EffectHttpApiQueryConfigError` with code `InvalidHttpClient` and the endpoint identity. Before, the tree was built and every execution of the endpoint rejected with an `EffectHttpApiQueryError` whose Cause held a `TypeError` defect. Clients from `HttpApiClient.make` are unaffected. Contract path errors such as `EndpointPathCollision` are still reported first.

### Patch Changes

- [#282](https://github.com/ueberBrot/effect-api-query/pull/282) [`02e6615`](https://github.com/ueberBrot/effect-api-query/commit/02e6615ef9a9dae3948e23f6cbf5908c6593f405) - Keep accepting explicitly JSON-encoded `Schema.Unknown`, `Schema.ObjectKeyword`, and opaque `Schema.declare` fields in `createContractHydrationRegistry` on Effect 4.2, such as `Schema.Json.pipe(Schema.decodeTo(Schema.Unknown))`. Fields that rely on Effect's implicit JSON fallback still throw `HydrationCodecError` with code `UnencodableSchema`.

- [#282](https://github.com/ueberBrot/effect-api-query/pull/282) [`02e6615`](https://github.com/ueberBrot/effect-api-query/commit/02e6615ef9a9dae3948e23f6cbf5908c6593f405) - An infinite query page input that returns a prepared input token now fails with a `TypeError`. Before, the key used the prepared value while the request used the token, so an HTTP page request was sent without its request parts.

- [#282](https://github.com/ueberBrot/effect-api-query/pull/282) [`02e6615`](https://github.com/ueberBrot/effect-api-query/commit/02e6615ef9a9dae3948e23f6cbf5908c6593f405) - When an RPC payload constructor rejects the input for a later infinite query page, the page fetch now fails with `EffectRpcQueryKeyError` and the code `PayloadConstructionFailed`, which names the RPC. Before, it failed with the raw Schema error. The first page already failed this way.

- [#282](https://github.com/ueberBrot/effect-api-query/pull/282) [`02e6615`](https://github.com/ueberBrot/effect-api-query/commit/02e6615ef9a9dae3948e23f6cbf5908c6593f405) - `QueryOwner.dispose()` reports a failure once when `owner.runMutation` wraps a tracked `mutationFn` that rejects with the same error.

- [#282](https://github.com/ueberBrot/effect-api-query/pull/282) [`02e6615`](https://github.com/ueberBrot/effect-api-query/commit/02e6615ef9a9dae3948e23f6cbf5908c6593f405) - Live and reset stream refetches no longer read Query Core's internal `Query.resetState`. A live refetch now restores `initialData` from the query options.

- [#282](https://github.com/ueberBrot/effect-api-query/pull/282) [`02e6615`](https://github.com/ueberBrot/effect-api-query/commit/02e6615ef9a9dae3948e23f6cbf5908c6593f405) - `dispose()` on a Layer-owned HTTP utility tree now interrupts running SSE and NDJSON live and streamed queries, as it already did for RPC streams. Before, an HTTP stream kept its response open and the query never settled.

## 0.10.0

### Minor Changes

- [#278](https://github.com/ueberBrot/effect-api-query/pull/278) [`c8dcbf6`](https://github.com/ueberBrot/effect-api-query/commit/c8dcbf6a0adce7cf12499d9bf37d9690773e5f5d) - Create RPC and HTTP utility trees from a Layer. Pass `layer` to `createRpcQueryUtils` or `createHttpApiQueryUtils` instead of `client` and `runtime`. The tree builds its client on the first request and keeps it until you call `dispose()`. Because construction is synchronous, you can create the tree at module level and use it with any TanStack Query adapter. The ready-client form still works.

  The Layer also provides the services that the RPC Schemas need, so `rpc.x.effect()` returns an Effect with no service requirements. The result type is `LayerOwnedUtils`.

- [#278](https://github.com/ueberBrot/effect-api-query/pull/278) [`c8dcbf6`](https://github.com/ueberBrot/effect-api-query/commit/c8dcbf6a0adce7cf12499d9bf37d9690773e5f5d) - Import specialist tools from `@ueberbrot/effect-api-query/advanced`. Query owners, prepared input, stream recovery and snapshots, event consumers, query descriptors, Reactivity invalidation, Schema structural sharing, `viewPrefix`, `createQueryFilter`, `queryEffects`, and hand-written hydration codecs moved there from the root. Change the import path. The names and behavior stay the same.

- [#278](https://github.com/ueberBrot/effect-api-query/pull/278) [`c8dcbf6`](https://github.com/ueberBrot/effect-api-query/commit/c8dcbf6a0adce7cf12499d9bf37d9690773e5f5d) - Read a typed failure with `getDeclaredError(query.error)`. It returns the failure, or `undefined` for defects, interruptions, composite Causes, and other errors. `InferDeclaredError<typeof leaf>` names the failure union. Use `dehydrateQueries` and `hydrateQueries` to send contract-derived snapshots from the server to the browser without running Effects yourself. The snapshot holds only successful queries that are not fetching.

### Patch Changes

- [#278](https://github.com/ueberBrot/effect-api-query/pull/278) [`c8dcbf6`](https://github.com/ueberBrot/effect-api-query/commit/c8dcbf6a0adce7cf12499d9bf37d9690773e5f5d) - `createHttpApiQueryUtils` now ignores a key encoder entry whose value is `undefined`, as `createRpcQueryUtils` already did. Before, an `undefined` entry for an unknown endpoint threw `UnknownKeyEncoder`.

- [#278](https://github.com/ueberBrot/effect-api-query/pull/278) [`c8dcbf6`](https://github.com/ueberBrot/effect-api-query/commit/c8dcbf6a0adce7cf12499d9bf37d9690773e5f5d) - `configureUtils` and `trackUtils` now reject leaves that a factory did not generate, including spread copies such as `{ ...rpc.users.get }`, with `TypeError("Expected a generated utility leaf")`. Pass the generated leaf itself.

- [#278](https://github.com/ueberBrot/effect-api-query/pull/278) [`c8dcbf6`](https://github.com/ueberBrot/effect-api-query/commit/c8dcbf6a0adce7cf12499d9bf37d9690773e5f5d) - Both factories now reject a key encoder that is not a function when they build the tree, with `TypeError("Key encoders must be functions")`. Before, the error came on the first key, or a `null` entry was dropped silently.

  A client method that returns something other than an Effect or a Stream now fails the request with the usual execution error, such as `EffectRpcQueryError`. The `TypeError` that names the operation is the defect in its Cause. Before, the request failed later with an unrelated error.

## 0.9.0

### Minor Changes

- [#262](https://github.com/ueberBrot/effect-api-query/pull/262) [`1182c6e`](https://github.com/ueberBrot/effect-api-query/commit/1182c6ef98905c07c842e6538e842ff6f254901c) - Isolate generated RPC and HTTP cache namespaces with versioned keys. Root and branch filters and native prefix defaults now match the entire caller key prefix, including objects and arrays, while still matching descendants.

  Upgrade the version or buster for persisted TanStack caches and discard snapshots with the old generated keys. Deploy matching versions on both sides of SSR and rebuild any hand-authored keys using the generated builders. Legacy keys can be ambiguous, so they cannot be migrated automatically.

- [#254](https://github.com/ueberBrot/effect-api-query/pull/254) [`6c2e9be`](https://github.com/ueberBrot/effect-api-query/commit/6c2e9be685ab2afd861a4f6f2fc104319bf7acd3) - `createContractHydrationRegistry` omits HTTP `metadata` codecs by default so unfiltered server-only response headers do not enter browser snapshots. Opt into derived metadata hydration with an explicit allowlist (`views: { metadata: { headers: [...] } }` or `paths[path].metadata: { headers: [...] }`) or supply a custom metadata codec.

- [#252](https://github.com/ueberBrot/effect-api-query/pull/252) [`38d7d43`](https://github.com/ueberBrot/effect-api-query/commit/38d7d433661ed701518acda559d9bb1f0031c2cd) - HTTP utility construction requires a custom key encoder when declared headers, query parameters, or URL-encoded non-body payloads match `HttpApi.RedactedNames` at the API, group, or endpoint level. Supply a safe `keyEncoders` entry or move credentials to transport middleware so annotated secrets do not enter canonical keys or dehydrated snapshots.

### Patch Changes

- [#275](https://github.com/ueberBrot/effect-api-query/pull/275) [`8863dd7`](https://github.com/ueberBrot/effect-api-query/commit/8863dd744480d8f806137c48cb49938df24de171) - Screen incoming values and cache plain array and object metadata once per pass in `schemaStructuralSharing`. Reusing container metadata across cycle detection, atom screening, and recursive sharing avoids repeated descriptor and own-key scans.

- [#260](https://github.com/ueberBrot/effect-api-query/pull/260) [`a2357f7`](https://github.com/ueberBrot/effect-api-query/commit/a2357f7399af76bfd0c1a0134e348e63ba707335) - Clear seeded RPC and HTTP accumulated stream data when a reset refetch starts. The query enters pending without cached data, and a failure before the first emission leaves the data cleared.

- [#275](https://github.com/ueberBrot/effect-api-query/pull/275) [`8863dd7`](https://github.com/ueberBrot/effect-api-query/commit/8863dd744480d8f806137c48cb49938df24de171) - Decouple HTTP metadata query preparation from the shared utility tree and mark `QueryClientService` and builder registries as pure. Bundlers now drop unused HTTP metadata and structural-sharing helpers from RPC-only and minimal consumer bundles.

- [#275](https://github.com/ueberBrot/effect-api-query/pull/275) [`8863dd7`](https://github.com/ueberBrot/effect-api-query/commit/8863dd744480d8f806137c48cb49938df24de171) - Poll ready stream pulls and completed deadline gates before awaiting or racing during stream publication, reducing per-chunk overhead in batched and coalesced streams.

- [#254](https://github.com/ueberBrot/effect-api-query/pull/254) [`6c2e9be`](https://github.com/ueberBrot/effect-api-query/commit/6c2e9be685ab2afd861a4f6f2fc104319bf7acd3) - Contract-derived hydration derives `HttpApiSchema.asNoContent` codecs from the decoded schema so cached synthesized values round-trip across `query`, `metadata.data`, and `infinite.pages` without re-invoking the `asNoContent` factory. Plain `NoContent` responses continue to normalize to `null`.

- [#258](https://github.com/ueberBrot/effect-api-query/pull/258) [`033bfdd`](https://github.com/ueberBrot/effect-api-query/commit/033bfddb8e0dcdc595fc7dad24aaf1f93a81f1cd) - Preserve all raw response header names as own properties when HTTP metadata queries refetch with default structural sharing. Freeze interceptor replacement and fallback envelopes and their header snapshots for both imperative fetches and cached results.

- [#252](https://github.com/ueberBrot/effect-api-query/pull/252) [`38d7d43`](https://github.com/ueberBrot/effect-api-query/commit/38d7d433661ed701518acda559d9bb1f0031c2cd) - Canonical HTTP request keys preserve repeated wire-parameter ordering when multiple URL-encoded entries flatten to the same serialized parameter name across query parameters, non-body payloads, or form-urlencoded payloads. Order-independent fixed-struct inputs keep their existing canonical keys.

- [#275](https://github.com/ueberBrot/effect-api-query/pull/275) [`8863dd7`](https://github.com/ueberBrot/effect-api-query/commit/8863dd744480d8f806137c48cb49938df24de171) - Reduce TypeScript instantiations for large RPC and HTTP utility trees. Standard `HttpApiClient.ForApi` clients and untouched groups bypass per-endpoint service and error derivation, prefixed `createRpcQueryUtils` calls match before unprefixed overloads, `ContainsRedacted` exits immediately on primitives, and sparse `configureUtils` retention and hydration helpers prune untouched branches.

- [#275](https://github.com/ueberBrot/effect-api-query/pull/275) [`8863dd7`](https://github.com/ueberBrot/effect-api-query/commit/8863dd744480d8f806137c48cb49938df24de171) - Replace serialized path collision keys with a segment trie during utility tree construction, scan segments without intermediate slices, and build HTTP error-mapping structures only when needed.

- [#254](https://github.com/ueberBrot/effect-api-query/pull/254) [`6c2e9be`](https://github.com/ueberBrot/effect-api-query/commit/6c2e9be685ab2afd861a4f6f2fc104319bf7acd3) - Contract-derived hydration inspects decoded schema children, declaration type parameters (such as `Option<RedactedFromValue>`), and suspended schemas for `Redacted` values and throws `HydrationCodecError` (`UnencodableSchema`) unless overridden or opted out with `false`.

- [#259](https://github.com/ueberBrot/effect-api-query/pull/259) [`bca2fed`](https://github.com/ueberBrot/effect-api-query/commit/bca2fed98b7bf479d16fcf01e95a339cd3722478) - Screen arrays before Schema validation and equivalence during opt-in structural sharing. Reject incoming cycles through supported containers before callbacks and check each shared container once during cycle detection.

- [#275](https://github.com/ueberBrot/effect-api-query/pull/275) [`8863dd7`](https://github.com/ueberBrot/effect-api-query/commit/8863dd744480d8f806137c48cb49938df24de171) - Build canonical HTTP request keys without copying the whole request twice. Compare duplicate header values with Effect structural equality instead of serializing JSON, reuse default request-part schema encoders across endpoints, and skip allocating cycle trackers for primitive key values.

## 0.8.0

### Minor Changes

- [#225](https://github.com/ueberBrot/effect-api-query/pull/225) [`678b6ac`](https://github.com/ueberBrot/effect-api-query/commit/678b6ac51935e909debcef963d8b56ee0ec58fff) - Replace `queryEffects.fetch` and `queryEffects.ensure` with `queryEffects.query`. Use `queryEffects.infiniteQuery` for pages. The API also exposes cache operations, prefetching, and stream snapshots.

- [#225](https://github.com/ueberBrot/effect-api-query/pull/225) [`678b6ac`](https://github.com/ueberBrot/effect-api-query/commit/678b6ac51935e909debcef963d8b56ee0ec58fff) - Build filters with `queryFilter` on utility roots, branches, and queryable leaves. Replace `createBranchQueryFilter` with this method. Use `createQueryFilter(leaf, view, encode)` for partial input.

- [#225](https://github.com/ueberBrot/effect-api-query/pull/225) [`678b6ac`](https://github.com/ueberBrot/effect-api-query/commit/678b6ac51935e909debcef963d8b56ee0ec58fff) - Replace `defineUtilsPolicy` with `defineRpcPolicy` or `defineHttpApiPolicy`. Both infer policy types from the contract before you acquire a client.

- [#225](https://github.com/ueberBrot/effect-api-query/pull/225) [`678b6ac`](https://github.com/ueberBrot/effect-api-query/commit/678b6ac51935e909debcef963d8b56ee0ec58fff) - Use a flat `paths` map in `configureUtils` to configure descendants. Put view options beside `interceptors` and mutation `callbacks`.

- [#225](https://github.com/ueberBrot/effect-api-query/pull/225) [`678b6ac`](https://github.com/ueberBrot/effect-api-query/commit/678b6ac51935e909debcef963d8b56ee0ec58fff) - Pass `{ input }` to key builders for operations that take input. Add stream policy fields to the same object when the view accepts them.

- [#233](https://github.com/ueberBrot/effect-api-query/pull/233) [`e603455`](https://github.com/ueberBrot/effect-api-query/commit/e603455ecf5fb888c84417a9fab559c1fcc32624) - Contract hydration rejects `Schema.ObjectKeyword` without an explicit JSON encoding. Use a concrete JSON schema or supply a view codec to preserve the cached value.

- [#225](https://github.com/ueberBrot/effect-api-query/pull/225) [`678b6ac`](https://github.com/ueberBrot/effect-api-query/commit/678b6ac51935e909debcef963d8b56ee0ec58fff) - Require Effect `>=4.1.4 <4.2.0` and TanStack Query Core `>=5.107.1 <6`.

- [#225](https://github.com/ueberBrot/effect-api-query/pull/225) [`678b6ac`](https://github.com/ueberBrot/effect-api-query/commit/678b6ac51935e909debcef963d8b56ee0ec58fff) - Use `call` or `effect` on unary RPC and buffered HTTP leaves, including multipart endpoints. `call` runs through the leaf runtime. `effect` returns the client’s Effect. The utility tree reserves both names.

- [#225](https://github.com/ueberBrot/effect-api-query/pull/225) [`678b6ac`](https://github.com/ueberBrot/effect-api-query/commit/678b6ac51935e909debcef963d8b56ee0ec58fff) - Replace the `runPromiseExit` factory option with `runtime`. Pass a runner function or an object with a `runPromiseExit` method, such as a `ManagedRuntime`.

### Patch Changes

- [#233](https://github.com/ueberBrot/effect-api-query/pull/233) [`e603455`](https://github.com/ueberBrot/effect-api-query/commit/e603455ecf5fb888c84417a9fab559c1fcc32624) - Pass a `ManagedRuntime` directly to `runQueryEvents` when its layers have no typed acquisition errors.

- [#225](https://github.com/ueberBrot/effect-api-query/pull/225) [`678b6ac`](https://github.com/ueberBrot/effect-api-query/commit/678b6ac51935e909debcef963d8b56ee0ec58fff) - Pass Effect’s default tag-keyed RPC client directly to `createRpcQueryUtils`. Flat RPC clients remain supported.

- [#225](https://github.com/ueberBrot/effect-api-query/pull/225) [`678b6ac`](https://github.com/ueberBrot/effect-api-query/commit/678b6ac51935e909debcef963d8b56ee0ec58fff) - Import typed utility and query-owner providers from `@ueberbrot/effect-api-query/react`. Install the optional React and TanStack React Query peers to use this entry point.

- [#225](https://github.com/ueberBrot/effect-api-query/pull/225) [`678b6ac`](https://github.com/ueberBrot/effect-api-query/commit/678b6ac51935e909debcef963d8b56ee0ec58fff) - Use `bindReactivityInvalidation` to map Effect Reactivity keys to QueryClient invalidation filters. The subscription closes with its Scope.

- [#225](https://github.com/ueberBrot/effect-api-query/pull/225) [`678b6ac`](https://github.com/ueberBrot/effect-api-query/commit/678b6ac51935e909debcef963d8b56ee0ec58fff) - Build each RPC or HTTP utility leaf on first access and reuse the frozen leaf on later reads. Factories still validate the tree up front.

- [#225](https://github.com/ueberBrot/effect-api-query/pull/225) [`678b6ac`](https://github.com/ueberBrot/effect-api-query/commit/678b6ac51935e909debcef963d8b56ee0ec58fff) - Pass existing registries and individual view codecs together to `createHydrationRegistry`.

- [#233](https://github.com/ueberBrot/effect-api-query/pull/233) [`e603455`](https://github.com/ueberBrot/effect-api-query/commit/e603455ecf5fb888c84417a9fab559c1fcc32624) - HTTP hydration derives query and metadata codecs from successful responses without converting middleware error schemas.

- [#225](https://github.com/ueberBrot/effect-api-query/pull/225) [`678b6ac`](https://github.com/ueberBrot/effect-api-query/commit/678b6ac51935e909debcef963d8b56ee0ec58fff) - Use `createContractHydrationRegistry` to derive codecs from an RPC or HTTP contract. Override individual views or supply a page-parameter codec for infinite queries.

- [#233](https://github.com/ueberBrot/effect-api-query/pull/233) [`e603455`](https://github.com/ueberBrot/effect-api-query/commit/e603455ecf5fb888c84417a9fab559c1fcc32624) - Stream snapshots wait for all accepted query functions to finish, including concurrent calls from a custom persister.

- [#233](https://github.com/ueberBrot/effect-api-query/pull/233) [`e603455`](https://github.com/ueberBrot/effect-api-query/commit/e603455ecf5fb888c84417a9fab559c1fcc32624) - A tracked `.call()` rejects after query owner retirement before invoking the ready client.

- [#225](https://github.com/ueberBrot/effect-api-query/pull/225) [`678b6ac`](https://github.com/ueberBrot/effect-api-query/commit/678b6ac51935e909debcef963d8b56ee0ec58fff) - Omit `keyPrefix` to use the default cache roots. RPC uses `["rpc"]`. HTTP uses `["http", api.identifier]`.

- [#233](https://github.com/ueberBrot/effect-api-query/pull/233) [`e603455`](https://github.com/ueberBrot/effect-api-query/commit/e603455ecf5fb888c84417a9fab559c1fcc32624) - Pass `{ interruptOnRetire: true }` to `owner.wrapRunner` to interrupt an Effect when the query owner retires, even when the caller supplies no abort signal.

- [#233](https://github.com/ueberBrot/effect-api-query/pull/233) [`e603455`](https://github.com/ueberBrot/effect-api-query/commit/e603455ecf5fb888c84417a9fab559c1fcc32624) - Streamed queries flush buffered values before reporting a failure. Live queries cancelled before the first value report cancellation.

- [#233](https://github.com/ueberBrot/effect-api-query/pull/233) [`e603455`](https://github.com/ueberBrot/effect-api-query/commit/e603455ecf5fb888c84417a9fab559c1fcc32624) - Exact key builders reject `skipToken` before invoking custom key encoders. Use `input: skipToken` on query options to skip execution.

- [#225](https://github.com/ueberBrot/effect-api-query/pull/225) [`678b6ac`](https://github.com/ueberBrot/effect-api-query/commit/678b6ac51935e909debcef963d8b56ee0ec58fff) - Inspect RPC and HTTP execution errors with `isEffectApiQueryError` and `getExecutionCause`. Use `matchDeclaredError` to handle tagged failures and `retryExecutionError` to set a retry limit.

- [#225](https://github.com/ueberBrot/effect-api-query/pull/225) [`678b6ac`](https://github.com/ueberBrot/effect-api-query/commit/678b6ac51935e909debcef963d8b56ee0ec58fff) - Use `QueryOwner.trackUtils` to track a utility tree’s queries and mutation functions for retirement. You can apply `configureUtils` before or after tracking.

- [#233](https://github.com/ueberBrot/effect-api-query/pull/233) [`e603455`](https://github.com/ueberBrot/effect-api-query/commit/e603455ecf5fb888c84417a9fab559c1fcc32624) - `flush` waits for other refetches to settle when a Reactivity invalidation binding throws.

- [#233](https://github.com/ueberBrot/effect-api-query/pull/233) [`e603455`](https://github.com/ueberBrot/effect-api-query/commit/e603455ecf5fb888c84417a9fab559c1fcc32624) - `QueryClientOperationError` is now a yieldable Effect tagged error. Its `cause` still holds the original QueryClient failure.

## 0.7.1

### Patch Changes

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Accumulate replacement stream history in one private buffer and publish it once after successful completion.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Cancel RPC and HTTP live queries cleanly when they abort before the first value. A stream that ends without a value still raises an empty-stream error.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Stop the Vite example from admitting queries while the retiring owner drains accepted mutations.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Flush pending stream batches and live values when the publication deadline passes during continuously ready pulls.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Reduce TypeScript work when consumers access many leaves of a large RPC utility tree.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Apply the Effect HTTP request parse options when building default query keys.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Include the normalized decoder options when inferring errors and runner requirements for HTTP SSE queries.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Infer errors and runner services from HTTP overloads that handle a subset of the declared request.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Create separate query and mutation caches for each owner and carry over callbacks from supplied caches.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - When HTTP header names differ only in case, compare their structured values without relying on object key order. Conflicting values still raise a key-generation error.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Preserve declared HTTP request parts supplied through getters or non-enumerable properties.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Apply metadata structural sharing and freeze the cached envelope when an interceptor returns a fallback.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Call HTTP client methods with their original receiver and avoid allocating a bound function for each request.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Reduce TypeScript work when inferring runner requirements for HTTP clients that mix standard methods and custom overloads.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Reduce the number of types TypeScript must instantiate when checking large HTTP utility trees.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Reduce TypeScript work when checking policies nested under `configureUtils` or `defineUtilsPolicy` scopes.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Release failed connection attempts before reconnecting and keep subsequent stream pulls independent of retry count.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Release the TanStack Start example clients even when a cache subscriber throws during disposal.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Expose the prepared input from loader descriptors when an input-bearing RPC decodes to undefined.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Track HTTP metadata queries in the Vite React example so retiring a query owner cancels those queries too.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Reuse the encode and decode functions for each hydration codec across cache entries.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Skip hashing when a cache key is too short or its view segment cannot match the branch query filter.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Skip hashing when a cache key is too short or its segments rule out the registered hydration codecs.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Copy HTTP SSE decoder options when applying a policy map so later edits to the original options cannot change configured keys or decoding.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Restore early matches for branch query filters whose leaves have different key lengths.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Check for cycles while sharing references in `schemaStructuralSharing`. This reduces work when updating large arrays of decoded records.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Accept native persister results in stream snapshots and block late query execution after timeout or cancellation.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Accept `sseOptions` in policy maps for streamed and live HTTP SSE queries. Call-site options take precedence.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Use Query Core's `query` method for `queryEffects.fetch` and `queryEffects.ensure`.

- [#222](https://github.com/ueberBrot/effect-api-query/pull/222) [`e544fa8`](https://github.com/ueberBrot/effect-api-query/commit/e544fa89ded66e8af1e5152c960fe73bbb485d6b) - Reduce the work needed to apply policies to selected branches or leaves of large utility trees.

## 0.7.0

### Minor Changes

- [#181](https://github.com/ueberBrot/effect-api-query/pull/181) [`d14f7b4`](https://github.com/ueberBrot/effect-api-query/commit/d14f7b45179222ea8e4e0d17f3870961c52826f8) - Add optional typed Effect operations over an application-supplied QueryClient, preserving shared fetching, unselected cache data, full execution Causes, and caller-only interruption.

- [#181](https://github.com/ueberBrot/effect-api-query/pull/181) [`d14f7b4`](https://github.com/ueberBrot/effect-api-query/commit/d14f7b45179222ea8e4e0d17f3870961c52826f8) - Add opt-in live snapshot coalescing with immediate first publication, fixed pending deadlines, final flush, and consistent configured cache identity.

  RPC live key types include an optional trailing policy tuple slot. This is a breaking type change released as a minor version below 1.0. Literal operation paths and query data/error tags remain intact.

- [#181](https://github.com/ueberBrot/effect-api-query/pull/181) [`d14f7b4`](https://github.com/ueberBrot/effect-api-query/commit/d14f7b45179222ea8e4e0d17f3870961c52826f8) - Support application-defined recovery cursors with explicit acceptance and gap policies while retaining numeric sequence convenience. Preserve connection and hook failure/service inference, scoped cleanup, retry and authoritative refresh behavior.

- [#181](https://github.com/ueberBrot/effect-api-query/pull/181) [`d14f7b4`](https://github.com/ueberBrot/effect-api-query/commit/d14f7b45179222ea8e4e0d17f3870961c52826f8) - Add opt-in Schema-defined reference sharing for immutable decoded atoms inside plain query-data containers, with explicit equivalence and native structural-sharing policies.

- [#181](https://github.com/ueberBrot/effect-api-query/pull/181) [`d14f7b4`](https://github.com/ueberBrot/effect-api-query/commit/d14f7b45179222ea8e4e0d17f3870961c52826f8) - Add `runQueryEvents` to consume application events against a query owner's native cache. Compose cursor recovery, typed updates and invalidation while retirement interrupts and drains consumption.

- [#181](https://github.com/ueberBrot/effect-api-query/pull/181) [`d14f7b4`](https://github.com/ueberBrot/effect-api-query/commit/d14f7b45179222ea8e4e0d17f3870961c52826f8) - Add optional acquired/borrowed query owner setup, precise accepted-work draining, guarded cache callbacks and idempotent retirement outside lifecycle-neutral factories. Register accepted work before starting it so immediate retirement still drains nested query runners and synchronous callbacks.

- [#181](https://github.com/ueberBrot/effect-api-query/pull/181) [`d14f7b4`](https://github.com/ueberBrot/effect-api-query/commit/d14f7b45179222ea8e4e0d17f3870961c52826f8) - Add typed loader descriptors with explicit input codecs and receiving-owner validation. Reuse selected input across independent server and browser owners with native hydration, providers and hooks.

### Patch Changes

- [#181](https://github.com/ueberBrot/effect-api-query/pull/181) [`d14f7b4`](https://github.com/ueberBrot/effect-api-query/commit/d14f7b45179222ea8e4e0d17f3870961c52826f8) - Make fetch/ensure Effects report QueryClientOperationError with the exact native rejection in cause. Foreign runner wrappers can no longer masquerade as the current query's declared failure. Generated wrappers and complete Effect Causes remain intact inside cause.

- [#181](https://github.com/ueberBrot/effect-api-query/pull/181) [`d14f7b4`](https://github.com/ueberBrot/effect-api-query/commit/d14f7b45179222ea8e4e0d17f3870961c52826f8) - Implement accumulated and live stream publication through stable Query Core cache operations, preserving existing stream policies, cancellation, and cleanup Causes while avoiding repeated full-cache scans.

## 0.6.1

### Patch Changes

- [#164](https://github.com/ueberBrot/effect-api-query/pull/164) [`56d6476`](https://github.com/ueberBrot/effect-api-query/commit/56d6476c6d69c35c371df6928ddeafa03f0649fe) - Support Effect 4.1 while retaining the 4.0.6 minimum. The Effect peer range is now `>=4.0.6 <4.2.0`.

## 0.6.0

### Minor Changes

- [#161](https://github.com/ueberBrot/effect-api-query/pull/161) [`260fa51`](https://github.com/ueberBrot/effect-api-query/commit/260fa5164f18a2aae3577a121518095a78bb371b) - Expose accumulated and live query builders for a single decoded HTTP `StreamNdjson` success, including declared response headers. Reuse stream retention, publication, snapshots, cancellation, and complete ready-client error and service inference. NDJSON uses the Effect declaration's decoder limits and has no SSE-specific options or key fields.

### Patch Changes

- [#158](https://github.com/ueberBrot/effect-api-query/pull/158) [`affa6a2`](https://github.com/ueberBrot/effect-api-query/commit/affa6a2e3e68a5096c0256a2a9f78f74474c3c24) - Reduce `configureUtils` overhead when applying sparse or repeated configuration to large utility trees.

- [#157](https://github.com/ueberBrot/effect-api-query/pull/157) [`c00e43c`](https://github.com/ueberBrot/effect-api-query/commit/c00e43cc17733fcc486d8ae08a9584ad014c5f16) - Allow newer Effect 4.0.x releases without peer-dependency conflicts. Effect 4.0.6 remains supported.

- [#160](https://github.com/ueberBrot/effect-api-query/pull/160) [`10075f5`](https://github.com/ueberBrot/effect-api-query/commit/10075f5c3a24eb7ce81c4dd54a91035e38fdd523) - Document and check opt-in structural sharing for immutable decoded Date, collection, Effect Option, and Schema class values using native Schema equivalence and Query policies. Cover nested reference reuse, explicit reference-only custom values, and frozen HTTP metadata without adding an export or changing defaults.

- [#156](https://github.com/ueberBrot/effect-api-query/pull/156) [`5d6e569`](https://github.com/ueberBrot/effect-api-query/commit/5d6e56909ff64f734d49ceaf93229769b7798034) - Remove obsolete pre-release migration instructions and links.

- [#159](https://github.com/ueberBrot/effect-api-query/pull/159) [`ee3d33e`](https://github.com/ueberBrot/effect-api-query/commit/ee3d33ef50ffe88519648f3876d917c032d8973d) - Lead the query-view hydration guide with typed codec registration and native snapshot preparation. Keep page-parameter codecs, stream cleanup, and metadata safety beside the workflows that need them.

## 0.5.0

### Minor Changes

- [#154](https://github.com/ueberBrot/effect-api-query/pull/154) [`2e586d9`](https://github.com/ueberBrot/effect-api-query/commit/2e586d9fddaebe1b58a938a702ce0f2920baada0) - Require Query Core >=5.104.4 <6 so infinite-query refetches preserve a cached null first page parameter.

### Patch Changes

- [#154](https://github.com/ueberBrot/effect-api-query/pull/154) [`2e586d9`](https://github.com/ueberBrot/effect-api-query/commit/2e586d9fddaebe1b58a938a702ce0f2920baada0) - Omit HTTP streaming request payloads and protocol upgrades from generated utility trees and their inferred types.

- [#154](https://github.com/ueberBrot/effect-api-query/pull/154) [`2e586d9`](https://github.com/ueberBrot/effect-api-query/commit/2e586d9fddaebe1b58a938a702ce0f2920baada0) - Preserve HTTP client service and error inference with Effect's streaming-payload generic. Service-free clients still need no runner; clients requiring services retain their runner requirement.

- [#154](https://github.com/ueberBrot/effect-api-query/pull/154) [`2e586d9`](https://github.com/ueberBrot/effect-api-query/commit/2e586d9fddaebe1b58a938a702ce0f2920baada0) - Update the exact Effect peer to 4.0.6. Applications must use the coordinated Effect 4.0.6 packages.

## 0.4.0

### Minor Changes

- [#151](https://github.com/ueberBrot/effect-api-query/pull/151) [`9b3565f`](https://github.com/ueberBrot/effect-api-query/commit/9b3565f84f25b96887f3589caf346076edc437d0) - Require accumulated stream keys and options to choose a positive `maxChunks` bound or `"unbounded"`. Set shared retention through `configureUtils` to omit it at call sites. Configured streams remain assignable to their original tree and leaf types.

- [#151](https://github.com/ueberBrot/effect-api-query/pull/151) [`9b3565f`](https://github.com/ueberBrot/effect-api-query/commit/9b3565f84f25b96887f3589caf346076edc437d0) - Infer native Vue results and React parallel-query selections and errors without explicit hook descriptors. Keep generic HTTP client errors and typed cache reads. Canonical payload slots are now opaque `unknown` values, and stream keys retain their fixed tuple shape.

  Reject generated mutation functions and keys in stored options and unions, and check extra builder options across every union member.

- [#151](https://github.com/ueberBrot/effect-api-query/pull/151) [`9b3565f`](https://github.com/ueberBrot/effect-api-query/commit/9b3565f84f25b96887f3589caf346076edc437d0) - Replace the separate policy, interceptor, and leaf-configuration helpers with `configureUtils` for trees, branches, and leaves. Preserve callback inference, scope specificity, and interceptor order across repeated configuration. Repeated mutation settings merge within their scope, and explicit `undefined` clears an inherited callback.

### Patch Changes

- [#151](https://github.com/ueberBrot/effect-api-query/pull/151) [`9b3565f`](https://github.com/ueberBrot/effect-api-query/commit/9b3565f84f25b96887f3589caf346076edc437d0) - Honor `sseOptions.dispatchEmptyNamedEvents` for HTTP streams. Validate its value and give enabled empty-event decoding a separate cache identity.

- [#151](https://github.com/ueberBrot/effect-api-query/pull/151) [`9b3565f`](https://github.com/ueberBrot/effect-api-query/commit/9b3565f84f25b96887f3589caf346076edc437d0) - Keep generated RPC utility trees and scoped configuration usable on large contracts without excessive TypeScript instantiation.

## 0.3.0

### Minor Changes

- [#145](https://github.com/ueberBrot/effect-api-query/pull/145) [`95a3c31`](https://github.com/ueberBrot/effect-api-query/commit/95a3c31b70e1e1a21fa9c4fcc54975b95182c7a9) - Add `createBranchQueryFilter` to select one query view across a generated root, branch, or leaf. It combines descendant view matching with native filter conditions and caller predicates without changing cache keys.

- [#145](https://github.com/ueberBrot/effect-api-query/pull/145) [`95a3c31`](https://github.com/ueberBrot/effect-api-query/commit/95a3c31b70e1e1a21fa9c4fcc54975b95182c7a9) - Add `configureQuery` and `configureMutation` to combine typed defaults and ordered interceptors on a frozen leaf while preserving every builder's inference. Local options override defaults, and mutation callback composition remains explicit.

- [#145](https://github.com/ueberBrot/effect-api-query/pull/145) [`95a3c31`](https://github.com/ueberBrot/effect-api-query/commit/95a3c31b70e1e1a21fa9c4fcc54975b95182c7a9) - Add `consumeEvents` to consume a native Effect Stream sequentially without caching history. It supports startup and exit callbacks, preserves handler failures, and runs the exit callback after stream cleanup. The application owns execution and resource lifetime.

- [#145](https://github.com/ueberBrot/effect-api-query/pull/145) [`95a3c31`](https://github.com/ueberBrot/effect-api-query/commit/95a3c31b70e1e1a21fa9c4fcc54975b95182c7a9) - Add `findDeclaredError` to return an Effect `Option` narrowed to one tagged failure. Defects, interruptions, composite Causes, and non-wrapper errors do not match; the original error and complete Cause remain available.

- [#145](https://github.com/ueberBrot/effect-api-query/pull/145) [`95a3c31`](https://github.com/ueberBrot/effect-api-query/commit/95a3c31b70e1e1a21fa9c4fcc54975b95182c7a9) - Add `prepareInput` to reuse construction, encoding, and canonicalization across repeated keys and query options on the same leaf. Retained execution inputs must remain unchanged. Handles cannot cross utility owners or replace mutation variables or infinite page mapper results.

- [#145](https://github.com/ueberBrot/effect-api-query/pull/145) [`95a3c31`](https://github.com/ueberBrot/effect-api-query/commit/95a3c31b70e1e1a21fa9c4fcc54975b95182c7a9) - Add `publicationMaxWaitMs` to accumulated streamed queries. Partial batches flush after the deadline even when the stream stays quiet, while cancellation awaits cleanup and preserves failures. An explicit deadline contributes to the stream key; omitted deadlines preserve existing keys and count-only behavior.

## 0.2.0

### Minor Changes

- [#140](https://github.com/ueberBrot/effect-api-query/pull/140) [`916478e`](https://github.com/ueberBrot/effect-api-query/commit/916478e6f0dc80b3f6bcfd3ab21a76f590feb87f) - Add `createQueryFilter` for native TanStack query filters scoped to a generated leaf and view. Typed explicit projections support partial canonical input matching without applying constructor defaults or assuming custom encoders are invertible.

- [#140](https://github.com/ueberBrot/effect-api-query/pull/140) [`916478e`](https://github.com/ueberBrot/effect-api-query/commit/916478e6f0dc80b3f6bcfd3ab21a76f590feb87f) - Add opt-in shared-before-local mutation callback composition and typed query and mutation execution interceptors. Preserve existing callback replacement by default, builder inference, native retries, cancellation, keys, and disabled queries.

- [#140](https://github.com/ueberBrot/effect-api-query/pull/140) [`916478e`](https://github.com/ueberBrot/effect-api-query/commit/916478e6f0dc80b3f6bcfd3ab21a76f590feb87f) - Add opt-in `publicationBatchSize` for accumulated RPC and HTTP SSE queries. Publish the first element immediately, preserve event order, and flush partial batches on completion or failure. Include nondefault publication policy in cache identity while retaining existing defaults and cancellation behavior.

- [#140](https://github.com/ueberBrot/effect-api-query/pull/140) [`916478e`](https://github.com/ueberBrot/effect-api-query/commit/916478e6f0dc80b3f6bcfd3ab21a76f590feb87f) - Add optional typed leaf/view hydration codecs, explicit infinite page-parameter codecs, service-free native callbacks, and an effectful registry that prepares complete native query batches before hydration.

- [#140](https://github.com/ueberBrot/effect-api-query/pull/140) [`916478e`](https://github.com/ueberBrot/effect-api-query/commit/916478e6f0dc80b3f6bcfd3ab21a76f590feb87f) - Add `recoverStream` for application-owned decoded Effect streams with ordered numeric cursors, duplicate suppression, cancellable retry delays, replay-expiry and gap refresh hooks, and observable connection-state callbacks. Preserve the original terminal Cause and keep resume cursors separate from logical query identity.

- [#140](https://github.com/ueberBrot/effect-api-query/pull/140) [`916478e`](https://github.com/ueberBrot/effect-api-query/commit/916478e6f0dc80b3f6bcfd3ab21a76f590feb87f) - Update runtime dependencies, including Effect and TanStack Query.

### Patch Changes

- [#140](https://github.com/ueberBrot/effect-api-query/pull/140) [`916478e`](https://github.com/ueberBrot/effect-api-query/commit/916478e6f0dc80b3f6bcfd3ab21a76f590feb87f) - Preserve fetched HTTP metadata structural sharing and frozen envelopes when observer options are rebuilt during an in-flight request, including replacement utility trees.

- [#140](https://github.com/ueberBrot/effect-api-query/pull/140) [`916478e`](https://github.com/ueberBrot/effect-api-query/commit/916478e6f0dc80b3f6bcfd3ab21a76f590feb87f) - Index stream hash-conflict checks by QueryCache and hash function. Reuse the index across executions and reconcile Query identity and insertion order through nested cache notifications, preserving collision guards when subscribers recreate removed entries. Release the subscription when the cache empties and rebuild it on the next execution. Native TanStack Query lookup behavior remains unchanged.

- [#140](https://github.com/ueberBrot/effect-api-query/pull/140) [`916478e`](https://github.com/ueberBrot/effect-api-query/commit/916478e6f0dc80b3f6bcfd3ab21a76f590feb87f) - Reuse schema key encoders, RPC input analysis, and HTTP endpoint descriptions for immutable Effect declarations, including those requiring custom encoders. Failed suspended-schema inspection remains retryable. Each eager utility tree still binds its own ready client, runner, prefix, and custom encoders; payload values and mutable option objects are never memoized.

- [#140](https://github.com/ueberBrot/effect-api-query/pull/140) [`916478e`](https://github.com/ueberBrot/effect-api-query/commit/916478e6f0dc80b3f6bcfd3ab21a76f590feb87f) - Clarify that native cancellation can start a replacement stream before the old iterator's asynchronous finalizer completes. Document application coordination for streams that require exclusive resources.

- [#140](https://github.com/ueberBrot/effect-api-query/pull/140) [`916478e`](https://github.com/ueberBrot/effect-api-query/commit/916478e6f0dc80b3f6bcfd3ab21a76f590feb87f) - Correct HTTP utility types for empty success declarations to expose buffered builders with null query data and void mutation results.

- [#140](https://github.com/ueberBrot/effect-api-query/pull/140) [`916478e`](https://github.com/ueberBrot/effect-api-query/commit/916478e6f0dc80b3f6bcfd3ab21a76f590feb87f) - Preserve complete stream finalizer Causes in RPC and HTTP execution errors, including finite completion and snapshot cleanup failures.

- [#140](https://github.com/ueberBrot/effect-api-query/pull/140) [`916478e`](https://github.com/ueberBrot/effect-api-query/commit/916478e6f0dc80b3f6bcfd3ab21a76f590feb87f) - Preserve interruption and cleanup defects in RPC and HTTP execution errors when cancellation interrupts a pending stream pull.

- [#140](https://github.com/ueberBrot/effect-api-query/pull/140) [`916478e`](https://github.com/ueberBrot/effect-api-query/commit/916478e6f0dc80b3f6bcfd3ab21a76f590feb87f) - Preserve complete source and cleanup Causes in stream recovery retry decisions and terminal failures.

## 0.1.0

### Minor Changes

- Initial release with typed queries, mutations, and paginated queries from Effect RPC and HTTP API contracts.

- Support accumulated and live streams, HTTP response metadata, and multipart uploads.

- Share query policies and cache filters, and capture stream snapshots for server rendering.
