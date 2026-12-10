# Move Effect support to 4.2

Status: Accepted. Amends the Effect peer range in [ADR 0045](0045-raise-0-8-0-peer-floors.md); its Query Core floor and the bounded-range policy in [ADR 0033](0033-bound-effect-support-to-a-patch-line.md) and [ADR 0042](0042-define-the-compatibility-promise.md) remain accepted.

## Context

Effect 4.2.0 became npm's `latest` tag. The peer range `>=4.1.4 <4.2.0` gives every new installation a peer conflict. The 4.2 release keeps every `effect/rpc`, `effect/http-api`, `Schema`, `Stream`, and `Layer` API the adapters use. It marks none of them stable.

Releases 4.1.5 to 4.2.0 fix behavior that users of the adapters see:

- RPC socket write failures become `RpcClientError` failures instead of defects.
- A stalled RPC stream consumer no longer blocks other responses on the same connection.
- `HttpApiClient` decodes more declared error bodies.

`HttpApiMiddleware.layerClientSecurity` builds client authentication from a declared security scheme. It fits the Layer-owned setup from [ADR 0060](0060-let-factories-own-a-layer-built-client.md).

Effect 4.2 turns `Schema.Json` into a declaration. `Schema.toCodecJson(Schema.Unknown)` now encodes through that declaration. An explicit `Schema.Json.pipe(Schema.decodeTo(Schema.Unknown))` therefore derives the same codec AST as the implicit fallback.

Query Core 5.108 fixes partial key matching and garbage-collection timers. Angular Query experimental 5.107.2 pins Query Core 5.107.2 exactly.

## Decision

- Publish the peer range `effect >=4.2.0 <4.3.0` in a pre-1.0 minor release.
- Pin development to Effect 4.2.0.
- Document `layerClientSecurity` for authenticated HTTP APIs.
- Detect reliance on the implicit JSON fallback in the source schema, before `Schema.toCodecJson`. Reject `Schema.Unknown`, `Schema.ObjectKeyword`, and opaque declarations without their own encoding. Accept them behind an explicit encoding.
- Include `contract-hydration` in `vp run effect-compatibility`.
- Keep the Query Core floor at 5.107.1 so Angular applications resolve one Query Core version.

## Consequences

Applications on Effect 4.1 must upgrade before they install this release. They get the upstream fixes above without extra configuration. The compatibility matrix checks one Effect version against the Query Core floor and current version.
