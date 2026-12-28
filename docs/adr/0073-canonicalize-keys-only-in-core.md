# Canonicalize keys only in core

Status: Accepted. Clarifies [ADR 0006](0006-use-canonical-semantic-json-for-payload-keys.md). Follows [ADR 0021](0021-share-utility-construction-through-private-modules.md).

## Context

ADR 0006 does not say what happens to an `undefined` member of a Schema-encoded value. Both adapters dropped it, as JSON does, but each with its own code. `HttpApi.RedactedNames` was checked twice, on the Schema and on the encoded value.

## Decision

An adapter only constructs and encodes input. `src/core/prepared-input.ts` canonicalizes every key. It drops `undefined` members of a default encoding and keeps custom encoder output strict.

One Schema check decides whether a declared secret name can reach a default key. Encoding strips undeclared members, so a closed Schema lists every wire name. `Schema.Struct({})` is the exception: it passes every member through, so it counts as open. A part with declared secret names needs a custom encoder if its Schema contains one of them, an open record, an empty struct, or a recursive Schema. In path parameters, only the names of the path template count, because Effect sends no others.

## Consequences

RPC and HTTP keys cannot come to differ in how they treat `undefined`. A part with declared secret names and an empty struct or a recursive Schema fails at setup, even if no input carries a secret.
