# Raise the minimum TypeScript version to 6.0.3

Status: Accepted. Amends the compiler minimum in [ADR 0035](0035-use-effect-enhanced-tsrs-for-development.md) and [ADR 0042](0042-define-the-compatibility-promise.md).

## Context

TypeScript 7.1 is stable. Keeping 5.9 as the oldest supported compiler requires three compiler generations. In the repository test suite, TypeScript 5.9.3 infers void for several infinite query page parameters and lacks the web platform types used by the examples and release tooling.

## Decision

Use TypeScript 6.0.3 as the minimum supported consumer compiler and the JavaScript compiler API dependency. Test public source and declaration fixtures, packed consumers and framework integrations against this minimum and the pinned Effect-enhanced TSRS compiler. Keep the development compiler on its existing Effect release.

## Consequences

Dropping TypeScript 5.9 support requires a pre-1.0 minor release. Applications should upgrade their compiler before adopting that release. Runtime peer ranges stay unchanged.
