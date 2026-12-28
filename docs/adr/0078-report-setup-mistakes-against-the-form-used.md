# Report setup mistakes against the form that the caller used

Status: Accepted. Extends [ADR 0057](0057-preserve-type-signature-variance-and-overload-inference.md) for the factory overloads.

## Context

`createRpcQueryUtils` and `createHttpApiQueryUtils` accept a Layer or a ready client. If no overload matches, TypeScript reports only the last one. The last one was the ready-client form, but every guide uses a Layer. A Layer without `RpcSerialization` therefore failed with "'layer' does not exist", which sends the reader the wrong way.

## Decision

The last overload of each factory takes the union of both option types. TypeScript then compares the call with the form that it resembles and names the real cause, such as the missing service.

A call with one of the two forms never selects the union overload. It exists for its error message, so do not remove it as redundant. It also accepts a value typed as either form, and then returns a union without a common `dispose`.

Each factory keeps at least four overloads. With three or fewer, TypeScript 5.9 lists every overload instead of only the last one.

## Consequences

Putting the Layer overloads last would fix the Layer errors but spoil the errors of the ready-client form.

A call that mixes the forms, such as `{ layer, runtime }`, and an empty `keyPrefix: []` still get an unhelpful message: TypeScript says that `layer` does not exist, or that the prefix is not assignable to `never`.
