# Derive hydration codecs from cached values

Status: Accepted. Amends point 3 of [ADR 0047](0047-derive-hydration-codecs-from-contracts.md) and [ADR 0058](0058-require-explicit-header-allowlist-for-metadata-hydration.md).

## Context

The cache holds decoded values, but contract hydration derived its codecs from the wire encoding. It then had to guess which union member a cached value belongs to.

## Decision

`cachedDataCodec` derives from `Schema.toType(success)`. It stores the index of the union member that accepts the value, at every level. If several members accept it, the member that encodes the most fields wins, so a subclass is not restored as its base class. `WithHeaders` stays a tagged pair of body and headers.

## Consequences

Contract transforms and decoding middleware no longer run during hydration. Both sides must run the same package version. A success with an opaque type keeps the encoding of the contract, so an ambiguous wire union can still restore the wrong member there.
