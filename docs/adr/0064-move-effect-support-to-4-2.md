# Move Effect support to 4.2 and Query Core to 5.108

Status: Accepted. Amends the peer ranges in [ADR 0045](0045-raise-0-8-0-peer-floors.md) and the implicit JSON fallback check in decision 4 of [ADR 0047](0047-derive-hydration-codecs-from-contracts.md). The bounded-range policy in [ADR 0033](0033-bound-effect-support-to-a-patch-line.md) and [ADR 0042](0042-define-the-compatibility-promise.md) remains accepted.

## Context

Effect 4.2.0 became npm's `latest` tag. The peer range `>=4.1.4 <4.2.0` gives every new installation a peer conflict. The 4.2 release keeps every `effect/rpc`, `effect/http-api`, `Schema`, `Stream`, and `Layer` API the adapters use. It marks none of them stable.

Releases 4.1.5 to 4.2.0 fix behavior that users of the adapters see:

- RPC socket write failures become `RpcClientError` failures instead of defects.
- A stalled RPC stream consumer no longer blocks other responses on the same connection.
- `HttpApiClient` decodes more declared error bodies.

`HttpApiMiddleware.layerClientSecurity` builds client authentication from a declared security scheme. It fits the Layer-owned setup from [ADR 0060](0060-let-factories-own-a-layer-built-client.md).

Effect 4.2 turns `Schema.Json` into a declaration. `Schema.toCodecJson(Schema.Unknown)` now encodes through that declaration. An explicit `Schema.Json.pipe(Schema.decodeTo(Schema.Unknown))` therefore derives the same codec AST as the implicit fallback, so ADR 0047's inspection of derived ASTs can no longer tell them apart.

Query Core 5.108 fixes partial key matching, which generated filters use, and garbage-collection timers, which owner retirement uses. Query Core 5.108.1 requires `getNextPageParam` for infinite execution. Angular Query moved from `@tanstack/angular-query-experimental` to `@tanstack/angular-query`, which ships with Query Core 5.108. The experimental package is deprecated.

## Decision

- Publish the peer ranges `effect >=4.2.0 <4.3.0`, `@tanstack/query-core >=5.108.4 <6`, and `@tanstack/react-query >=5.108.4 <6` in a pre-1.0 minor release.
- Pin development to Effect 4.2.0 and Query Core 5.108.4. Check every framework wrapper on Query Core 5.108.4, with Angular through `@tanstack/angular-query`.
- Document `layerClientSecurity` for authenticated HTTP APIs.
- Detect reliance on the implicit JSON fallback in the source schema, before `Schema.toCodecJson`. Reject `Schema.Unknown`, `Schema.ObjectKeyword`, and opaque declarations without their own encoding. Accept them behind an explicit encoding. Keep the derived-AST inspection for the other unencodable schemas.
- Include `contract-hydration` in `vp run effect-compatibility`.

## Consequences

Applications on Effect 4.1 or Query Core below 5.108.4 must upgrade before they install this release. They get the upstream fixes above without extra configuration. `queryEffects.infiniteQuery` and `queryEffects.prefetchInfinite` require `getNextPageParam`. The compatibility matrix checks one Effect version and one Query Core version.
