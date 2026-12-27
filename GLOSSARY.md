# Effect API Query

These terms describe how the package builds TanStack Query utilities from Effect RPC and HTTP contracts.

## Generated API

**RPC utility tree**: A nested object built from literal Effect RPC tags. Branches represent RPC namespaces. Unary and streaming leaves provide typed key and option builders. Unary leaves also support direct execution. Roots, branches, and leaves provide colocated query filters. _Avoid_: Router, generated client

**HTTP utility tree**: A nested object built from the literal group and endpoint identifiers in an Effect HttpApi. Supported buffered, SSE, and NDJSON endpoints provide typed key and option builders. Buffered endpoints support direct execution, including multipart mutations. Roots, branches, and queryable leaves provide colocated query filters. Endpoints in top-level groups appear at the root. _Avoid_: RPC utility tree, generated client

**Query data**: The successful decoded RPC or HTTP value that TanStack Query receives. Buffered queries and live queries convert successful `undefined` to `null`. Accumulated stream elements and mutation data keep their original values. _Avoid_: RPC success value when it is `undefined`

**Accumulated streamed query**: A streaming RPC or HTTP SSE/NDJSON view that caches emitted values in order. It can limit the cache to a recent history. Refetches can reset, append to, or replace the cached sequence. _Avoid_: Live query, infinite query

**Live query**: A streaming RPC or HTTP SSE/NDJSON view that caches only the latest emitted value. It converts `undefined` to `null`. Stream completion preserves the latest value. Completion before the first emission produces a package error. Aborting before the first emission follows native cancellation. _Avoid_: Accumulated streamed query, subscription

**HTTP metadata view**: A buffered HTTP query view with decoded query data and an immutable snapshot of the response status and raw string headers. Declared decoded header wrappers remain part of the data. _Avoid_: Raw response, header-wrapped success

**Policy map**: Application-owned defaults, interceptors, mutation callbacks, and declared invalidation for generated utilities. A tree or branch can name descendants with a flat `paths` map. `defineRpcPolicy` and `defineHttpApiPolicy` check reusable maps against contracts before client acquisition. `configureUtils` applies the map. _Avoid_: Plugin registry, contract annotation

**Invalidation target**: A utility tree, branch, or leaf, or a native query filter, that a mutation configuration lists in `invalidates`. A successful mutation marks the matching queries as stale. _Avoid_: Cache tag, cache policy on the contract

## Payloads and keys

**HTTP request input**: The decoded request parts that a ready HTTP API client accepts: declared params, query, headers, and payload. Response controls are excluded. RPC payload constructors do not apply to HTTP request input. _Avoid_: Payload constructor input, wire request

**Payload constructor input**: The value that a call site passes to an RPC payload Schema constructor. It can omit fields that constructor defaults supply. _Avoid_: Normalized payload, encoded payload

**Normalized payload**: The payload Schema's decoded `Type` after its constructor applies defaults and validates the input. _Avoid_: Payload constructor input, encoded payload

**Query-stable payload Schema**: An RPC payload Schema whose constructor accepts its normalized value again without changing the value's encoded meaning. _Avoid_: Deterministic encoder, universally idempotent Schema

**Canonical key payload**: The immutable, JSON-safe representation of a normalized payload that identifies a cache entry. It is independent of the transport encoding for a protocol. _Avoid_: Wire payload, raw input

**Key prefix**: An optional non-empty tuple of JSON-safe values that the caller supplies to namespace a utility tree. Omitting it defaults to `readonly []`. Generated roots encode the complete tuple as one versioned namespace segment followed by an adapter discriminator. HTTP roots add the API identifier. _Avoid_: Automatic namespace, client identity

**Prepared input**: An opaque handle that reuses one utility leaf's normalized execution input and canonical key payload. The caller keeps retained values unchanged. Configured copies share the owner; other leaves and utility trees cannot use the handle. _Avoid_: Input snapshot, global memoization

**Filter projection**: A typed conversion from application filter input to the partial canonical key payload to match. Omitted fields place no constraint on the matched entries. _Avoid_: Partial payload constructor, decoded partial key

**Decoded-value sharing**: The default structural sharing of generated options. It keeps the cached reference of a decoded value when the next value has the same class and content, and replaces values whose state it cannot see. _Avoid_: Schema equivalence, memoization

**Hydration codec**: A paired encoding and decoding for the cached data of one generated leaf and query view. Infinite data also requires an explicit page-parameter encoding and decoding. _Avoid_: Result schema, universal serializer

**Publication batch**: An ordered group of stream emissions published together to an accumulated query's cached history. _Avoid_: Transport batch, dropped events

## Execution and failures

**Cancellable command**: An application operation with an identifier assigned before work starts, observable progress, and an explicit cancellation request. Its terminal domain state is independent of the TanStack mutation state. Cancellation stops future work without undoing completed work. _Avoid_: Mutation cancellation, rollback

**Ready RPC client**: A tag-keyed (`RpcClient`) or flat (`RpcClient.Flat`) Effect RPC client acquired within a Scope. The default tag-keyed client is the primary shape. The Scope stays alive while an RPC utility tree uses the client. The caller owns the Scope and disposal. _Avoid_: Client factory, owned client

**Layer-owned utility tree**: An RPC or HTTP utility tree that a factory builds from a Layer. It builds its client on first execution and releases the client and Layer resources through `dispose`. _Avoid_: Managed client, owned client

**Drain**: Letting started work finish before resources are released. `dispose` on a Layer-owned utility tree rejects new executions, interrupts the queries and streams that the tree started, waits for their finalizers and for its mutations and `call` executions that already started, and then closes the runtime, the client, and the Layer resources. _Avoid_: Flush, immediate close

**Ready HTTP API client**: An acquired Effect HttpApiClient. The caller owns its transport, middleware, runtime, and resource lifetime. _Avoid_: URL client, client factory, owned client

**RPC execution error**: An `Error` that the package produces when an RPC Effect returns a failed `Exit`. It identifies the RPC and operation. It preserves the complete Effect `Cause` without retaining the input. _Avoid_: Catch-all adapter error, configuration error

**HTTP execution error**: An `Error` that the package produces when an HTTP Effect returns a failed `Exit`. It identifies the declared API, group, endpoint, method, and operation. It preserves the complete Effect `Cause`. _Avoid_: Sanitized Cause, configuration error

**Configuration error**: An error that rejects invalid utility configuration during preparation or execution. _Avoid_: RPC execution error

**Key-generation error**: A synchronous error that occurs while the package derives canonical cache identity from RPC payload constructor input or HTTP request input. _Avoid_: RPC execution error, configuration error

**Query owner**: An opt-in application lifetime with an independent native QueryClient, explicitly acquired resources, and registered work. Retirement stops admission, aborts queries, drains registered local work, and releases acquired resources. Borrowed resources remain caller-owned. _Avoid_: Generated client, mutation cancellation

**Recovery cursor**: The last locally accepted event position in one stream consumption. Numeric convenience uses increasing nonnegative safe integers; an application cursor policy defines acceptance and optional gap detection for other protocols. It is attempt-local resume state outside semantic query identity, not a durable acknowledgement or downstream processing checkpoint.

**Loader descriptor**: A transferable strict-JSON selection of one generated operation, query view, compatibility identifier and explicitly encoded input, with canonical input identity. Rebinding validates it and prepares the input for the receiving ready-client owner. It contains no query data or prepared-input token. _Avoid_: Hydration snapshot, authorization token
