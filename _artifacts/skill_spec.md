# Effect API Query skill coverage

The package builds TanStack Query utilities from Effect RPC and HTTP contracts. A utility tree either builds its client from a Layer and closes it through `dispose`, or receives a ready client that the application owns. Applications choose the transport Layer, authentication, cache ownership, and serialization policy.

## Structure

One `effect-api-query` skill covers the library. Its activation description supports automatic discovery. The entry point contains shared rules and directs conditional tasks to six references:

| Reference | Tasks |
| --- | --- |
| RPC | Layer-owned and ready-client setup, merged contracts, payload construction, canonical identity |
| HTTP | Layer-owned and ready-client setup, client security with a declared client error for signed-out users, decoded requests, SSE and NDJSON, multipart mutations, metadata |
| Query patterns | Inference, skipping, prepared input ownership, pages, stream view choice, staleTime on stream views, publication batches, recovery and tracing |
| Cache workflows | Typed policies, interceptors, partial filters, declared-error reads, transient-only retries, `Retry-After`, declared invalidation, default sharing of decoded values and links between records, one-entity optimistic writes with mutation scope, overlapping writes, Effect cache operations, Reactivity invalidation, Layer-owned tree switches, owners, and scoped event consumption |
| Hydration and SSR | Snapshots, contract-derived registries and their prefix matching, Promise snapshot helpers, typed view overrides, per-request server trees, preparation and cleanup |
| Frameworks and hosts | Native providers without a library provider, optional React owner context, Next.js App Router, Suspense, Vite hot-reload disposal, test seams, reactive accessors, declared peers and checked combinations, transports and hosts |

Consumers load the guidance from installed `@ueberbrot/effect-api-query` without repository-local authoring skills. The skill folder also ships `agents/openai.yaml`, the optional OpenAI Codex interface metadata (display name, short description, default prompt) with Codex's default invocation policy. Planning records remain outside the shipped package.

## Sources and boundaries

The [domain map](domain_map.yaml) records task coverage and failure modes. The [skill tree](skill_tree.yaml) records skill paths and source mappings. Public declarations and runtime define API facts. Application modules define domain and cache coordination. Library documentation explains generated options, keys, inference, policies, and cleanup contracts. Integration pages explain native providers and consumers. Runnable examples demonstrate application protocols.

Keep guidance within existing library behavior. Preserve application ownership and qualify support through [frameworks and hosts](../skills/effect-api-query/references/frameworks-and-hosts.md).

## Validation

Native Intent maintenance detects source changes and records justified outcomes for the owned skill and planning records. Run `intent maintainer check` and report pending work. Finish with the uncached scoped `skills-check` task. Leave unrelated skills unresolved.

Strict compiler fixtures with TypeScript 6.0.3 and the pinned Effect-enhanced TSRS compiler check public declarations and documentation examples. Runtime tests and application examples cover cache views, cancellation, hydration, and ownership. Native builds validate package declarations and exports.

The compatibility reference owns the version table. Framework guidance links to it and distinguishes library peers, wrapper framework peers, and exact checked combinations. Native framework consumer fixtures check TypeScript hook inference against a packed package. Framework component compilers and application builds follow their own tooling requirements.

Exact coordinated Effect development pins are separate from the bounded consumer peer range. `vp run effect-compatibility` checks the pinned Effect and Query Core floors, which also serve as the development pins using the existing public compiler fixtures and focused execution, cancellation, and hydration tests against a packed package. Required APIs, type contracts, or correctness fixes raise the minimum; other range changes require compatibility evidence. Future minors require review. The existing skill, six references, and source mappings cover this dependency-selection task.

The usability batch reuses the existing executable consumer fixtures:

| Task | Checks |
| --- | --- |
| Configure tree, branch, and leaf policies with local inference | `tests/types/utility-configuration-contract.ts`, `tests/types/rpc-large-contract.ts`, `tests/core/configure-utils.test.ts`, `tests/core/configure-utils-composition.test.ts` |
| Keep query tokens out of mutation variables, direct calls with missing input, and page results | `tests/core/input-ownership.oracle.test.ts`, `tests/types/query-usability-contract.ts` |
| Choose explicit or configured accumulated retention | `tests/types/utility-configuration-contract.ts`, `tests/core/configure-utils.test.ts`, `tests/http/cached-views.test.ts` |
| Consume public options through native reactive framework hooks | `tests/framework-consumers/`, `tests/types/generic-client-error-contract.tsx`, `scripts/check-framework-consumers.mts` |
| Infer operation inputs, views, and failures with local policy inference | `tests/types/helper-contract.ts`, `tests/types/docs-policies.ts`, `tests/core/configure-utils-composition.test.ts` |
| Share decoded values between fetches by default | `tests/types/docs-default-sharing.ts`, `tests/core/decoded-sharing.test.ts`, `tests/core/sharing-policy.oracle.test.ts`, `tests/core/sharing-lifetime.oracle.test.ts`, `tests/core/array-sharing.oracle.test.ts`, `tests/core/builtin-sharing.oracle.test.ts`, `tests/core/effect-scalar-sharing.oracle.test.ts`, `tests/core/record-sharing.oracle.test.ts`, `tests/core/container-sharing.oracle.test.ts`, `tests/core/graph-sharing.oracle.test.ts`, `tests/core/sharing-limits.oracle.test.ts` |
| Restore a snapshot in React with `HydrateQueries` | `tests/react/hydrate-queries.test.tsx`, `tests/types/docs-nextjs-providers.tsx` |
| Declare the queries that a mutation invalidates | `tests/core/mutation-invalidation.test.ts`, `tests/types/docs-policies.ts` |
| Follow a server's `Retry-After` in the HTTP client Layer | `tests/http/retry-after.test.ts`, `tests/types/docs-retry.ts` |
| Test components and cache rules with seeded data, a replaced `fetch`, or an in-memory client | `tests/types/docs-test-queries.test.tsx`, `tests/types/docs-test-queries-clients.test.ts` |
| Share decoded values with the default, `Equal`, or a custom function, with frozen metadata | `tests/types/docs-structural-sharing.ts`, `tests/types/docs-structural-sharing-use.ts`, `tests/rpc/create-utils-structural-sharing.test.ts`, `tests/http/structural-sharing.test.ts` |
| Select every input of a supported view and preserve exact tagged reads | `tests/rpc/create-utils-keys.test.ts`, `tests/types/helper-contract.ts` |
| Share typed RPC and HTTP retry decisions | `tests/types/docs-retry.ts` |
| Render a minimal React application from a module-level Layer-owned tree with only `QueryClientProvider` | `tests/types/docs-react-setup.tsx`, `tests/types/docs-react-entry.tsx`, `examples/vite-react/tests/minimal-setup.test.tsx` |
| Create Layer-owned RPC and HTTP trees from whole contracts, build on first execution, and dispose | `tests/types/docs-rpc-quick-start-api.ts`, `tests/types/docs-http-quick-start-api.ts`, `tests/types/layer-setup-contract.ts`, `tests/core/layer-setup.test.ts` |
| Start per-user owners from the advanced subpath and expose them through the React context | `tests/types/docs-react-owner.ts`, `tests/types/react-subpath-contract.tsx`, `tests/core/query-owner.test.ts` |
| Read a declared failure with `getDeclaredError` and name it with `InferDeclaredError` | `tests/types/docs-handle-failures.ts`, `tests/types/docs-react-setup.tsx` |
| Transfer service-free contract snapshots with `dehydrateQueries` and `hydrateQueries` | `tests/core/hydration-snapshot.test.ts`, `tests/types/docs-nextjs-providers.tsx`, `tests/types/docs-nextjs-page.tsx` |
| Reset initial Suspense errors, retain failed-refetch data, start reads together | `tests/types/docs-suspense.tsx`, `tests/types/react-queries-contract.tsx`, `examples/vite-react/tests/suspense-recovery.test.tsx` |
| Trace lazy stream emissions and awaited cleanup | `tests/types/docs-stream-tracing.ts`, `examples/vite-react/tests/stream-tracing.test.ts` |
| Consume events with an owner's cache and a managed runtime | `tests/types/query-events-contract.ts`, `tests/core/query-events.test.ts` |
| Derive hydration codecs from encodable contract success schemas | `tests/core/contract-hydration.test.ts` |
| Retry only transient failures from the QueryClient default | `tests/core/retry-transient-failures.test.ts`, `tests/types/docs-retry.ts`, `tests/types/docs-handle-failures.ts` |
| Dispose a Layer-owned tree with its built-in drain, a timeout, `await using`, a per-request server tree, or a tenant switch | `tests/core/layer-dispose-drain.test.ts`, `tests/core/layer-setup.test.ts`, `tests/types/docs-client-lifecycle.ts`, `tests/types/docs-request-handler.ts`, `tests/types/docs-switch-cache-owners.ts` |
| Fail a signed-out HTTP credential with the middleware's declared client error | `tests/types/docs-http-auth.ts`, `tests/types/docs-account-contract.ts` |
| Keep stream views connected and read the latest value from accumulated history | `tests/core/streamed-query-stale-time.test.ts`, `tests/types/docs-policies.ts`, `tests/types/docs-functionality.ts` |
| Write one entity optimistically with its exact key and a mutation scope | `tests/types/docs-optimistic-writes.ts` |
| Mark reads stale on each application event | `tests/types/docs-refresh-from-events.ts` |
| Stream RPCs over HTTP with NDJSON, and share one WebSocket through a Layer | `tests/types/docs-rpc-stream.ts`, `tests/types/docs-websocket-client.test.ts`, `tests/fixtures/docs-websocket-use.ts` |
| Send a token, keep the status of a gateway error, and trace every request | `tests/types/docs-transport.test.ts` |

These checks verify the recommended APIs and observable behavior. A fresh isolated consumer session supplies separate evidence. This authoring session does not establish skill discovery or consumer reliability.

## Coverage and batch history

The guidance covers the public API of package `0.13.0`. ADRs own decisions, `CHANGELOG.md` lists what each release changed, and Git, pull requests, and `.intent/review-state.json` hold the evidence for each batch. Add an entry here only for a decision that none of them records. Keep it to one line without test counts, CI links, or handoff notes.

- **No upgrade guidance:** The skill and the docs describe the current version. Migration steps belong in the changelog.
- **Canonical pages:** Type Inference, Defaults and Policies, and Cache Keys and Filters own their topics. Other pages link to them.
- **Demo setup:** The documentation's examples page owns the steps and limits of the example applications. Consumers do not run them, so the skill leaves them out.
- **Example renderer:** The example applications keep standard React. A trial of Redact showed no development-speed benefit.
- **Wide RPC stream keys (#179):** Configured no-argument stream calls keep a wide key type, because they can inherit a policy slot that a narrow type would misstate.
- **Intent `sources` field:** The generic skill-creator validator rejects it. Keep the field and validate with Intent.

Remaining work: automatic skill discovery is unverified. Fresh agents solved both task sets with the `0.11.0` skill, but no fresh agent has tried the features added in `0.12.0`.
