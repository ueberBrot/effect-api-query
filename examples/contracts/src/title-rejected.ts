import * as Schema from "effect/Schema";
import { TaggedError as taggedErrorClass } from "effect/Schema";

export class TitleRejected extends taggedErrorClass<
  TitleRejected,
  { readonly brand: unique symbol }
>()("TitleRejected", {
  message: Schema.String,
}) {}
