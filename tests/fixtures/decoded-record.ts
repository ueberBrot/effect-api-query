import * as Schema from "effect/Schema";

export class DecodedRecord extends Schema.Class<
  DecodedRecord,
  { readonly brand: unique symbol }
>("DecodedRecord")({ value: Schema.Unknown }) {}
