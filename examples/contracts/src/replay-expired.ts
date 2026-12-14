import { TaggedError as taggedErrorClass } from "effect/Schema";

export class ReplayExpired extends taggedErrorClass<
  ReplayExpired,
  { readonly brand: unique symbol }
>()("ReplayExpired", {}) {}
