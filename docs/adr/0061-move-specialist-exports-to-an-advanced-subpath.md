# Move specialist exports to an advanced subpath

Status: Accepted. Extends [ADR 0048](0048-add-optional-react-subpath-wiring.md). Applies before the compatibility promise in [ADR 0042](0042-define-the-compatibility-promise.md) reaches 1.0. `schemaStructuralSharing` was removed later, see [ADR 0067](0067-share-decoded-values-by-default.md).

## Context

The root entry point exported about 45 runtime names. Editors listed query owners, stream recovery, event consumers, descriptors, and manual codecs next to the two factories. New users could not tell the everyday API from specialist tools.

## Decision

Publish `@ueberbrot/effect-api-query/advanced`. Move to it: `acquireQueryOwner`, `prepareInput`, `recoverStream`, `consumeEvents`, `runQueryEvents`, `queryEffects` and its service and error, `createQueryDescriptor` and its error, `bindReactivityInvalidation`, `schemaStructuralSharing`, `fetchStreamSnapshot`, `viewPrefix`, `createQueryFilter`, `createHydrationRegistry`, `queryViewCodec`, `infiniteQueryCodec`, `hydrationCallbacks`, and their option and result types.

The root keeps the factories, policies, `configureUtils`, errors and error helpers, inference types, contract-derived hydration, the snapshot helpers, `skipToken`, and types that generated leaves expose, such as `PreparedInput`.

## Consequences

The root completions describe the common path. Moving a name is a breaking change and needs a minor release before 1.0. A 1.0 release can promise the root and keep the advanced subpath under a separate stability statement.

The policy constructors `defineRpcPolicy` and `defineHttpApiPolicy` were removed later, because `configureUtils` checks a policy itself. `createQueryDescriptor` and its error were removed too. A loader returns its input, and the component passes that input to the same builder.

`consumeEvents` was removed later. It only combined `Stream.runForEach`, `Effect.andThen`, and `Effect.onExit`. `runQueryEvents` keeps the same options as `QueryEventsOptions`.
