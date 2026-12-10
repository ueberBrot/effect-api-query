# Use only public dependency APIs

Status: Accepted. Extends the public-primitive rule of [ADR 0037](0037-own-stream-publication-through-query-core.md) from Query Core to Effect.

## Context

ADR 0037 limits the stream adapter to public Query Core primitives. The adapter still read `Query.resetState`, which Query Core marks `@internal`. Hydration called `SchemaAST.mapOrSame`, which Effect marks `@internal`. Internal members can change or disappear in a patch release, and the peer ranges cannot protect against that.

## Decision

Source code under `src/` uses no Effect or Query Core member that is marked `@internal`. Stream restarts build their state from public `Query.options` and `Query.setState`, the same way Query Core derives the initial state from `initialData` and `initialDataUpdatedAt`. Hydration maps AST arrays with its own helper.

`tests/tooling/no-internal-apis.test.ts` resolves every identifier in `src/` with the TypeScript checker and fails when its declaration carries an `@internal` tag. For Effect it also reads the tag from the source file, because Effect's declaration files drop the comment.

## Consequences

A live refetch calls an `initialData` function again. Without `initialDataUpdatedAt`, the restored data gets the refetch time instead of the query creation time. A needed internal API now requires an upstream request or a new ADR.
