import { TaggedError as taggedErrorClass } from "effect/Schema";

export class FeedDisconnected extends taggedErrorClass<
  FeedDisconnected,
  { readonly brand: unique symbol }
>()("FeedDisconnected", {}) {}
