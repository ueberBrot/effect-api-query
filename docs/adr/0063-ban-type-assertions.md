# Ban type assertions

Status: Accepted.

## Context

Type assertions satisfy the compiler without proving anything at runtime. Erased generics hid several unchecked assertions in adapter and test code.

## Decision

Configure `typescript/consistent-type-assertions` with `assertionStyle: "never"`. The rule still allows `as const`. Prefer generics that carry the type, overloads, `satisfies`, runtime checks through `Predicate` or `Schema`, and typed fixtures.

An assertion is allowed only where TypeScript cannot express a fact the code already guarantees, such as an erased overload implementation. Each one needs a line-level lint exception with a reason. A `@ts-expect-error` that hides an assignment error counts as an assertion; use a typed fixture instead.

## Consequences

Reviewers see every remaining assertion as an explicit exception. New code needs a runtime check or a better type instead of a cast.
