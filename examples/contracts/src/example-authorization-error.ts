import * as Schema from "effect/Schema";
import { TaggedError as taggedErrorClass } from "effect/Schema";

export class ExampleAuthorizationError extends taggedErrorClass<
  ExampleAuthorizationError,
  { readonly brand: unique symbol }
>()("ExampleAuthorizationError", {
  reason: Schema.Literal("missing-example-authorization"),
}) {}
