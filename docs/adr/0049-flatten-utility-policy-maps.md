# Flatten utility policy maps

Status: Accepted. Partially amends [ADR 0032](0032-configure-utility-trees-and-require-stream-retention.md) for configuration syntax.

## Context

A policy for one descendant required a nested wrapper for each branch. View options also sat inside a separate object from interceptors and mutation callback controls.

## Decision

Put view options beside `interceptors` and mutation `callbacks`. Use a flat `paths` map on trees and branches. Resolve relative paths against the actual utility segments, including dots in literal HTTP identifiers. Reject unknown and ambiguous paths before accessing leaves. Apply configuration from broad to specific regardless of property order. A leaf accepts its view configuration directly.

`configureUtils` checks a policy map against the utility tree. A map in its own module uses `satisfies UtilsConfiguration<typeof tree>`. `defineRpcPolicy` and `defineHttpApiPolicy` were removed: they returned their argument and repeated the `keyPrefix` and client error that the tree type already holds.

Read path names from the phantom metadata in [ADR 0046](0046-lazy-memoized-frozen-leaves-and-unified-key-inputs.md). Preserve that metadata when a policy supplies required stream retention so later configuration calls still infer paths.

## Consequences

Leaf callbacks retain their operation types. Stream retention, option precedence, and callback composition follow ADR 0032. Applications can configure a branch or leaf directly when distinct HTTP nodes share one dotted path.
