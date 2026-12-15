import * as Schema from "effect/Schema";
import { TaggedError as taggedErrorClass } from "effect/Schema";

export class RevisionConflict extends taggedErrorClass<
  RevisionConflict,
  { readonly brand: unique symbol }
>()("RevisionConflict", {
  currentEtag: Schema.String,
}) {}
