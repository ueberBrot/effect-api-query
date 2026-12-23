import * as Schema from "effect/Schema";

export class Reading extends Schema.Class<
  Reading,
  { readonly brand: unique symbol }
>("Reading")({
  id: Schema.Int,
  note: Schema.OptionFromNullOr(Schema.String),
  values: Schema.ReadonlyMap(Schema.String, Schema.Int),
}) {}

export const Report = Schema.Struct({
  revision: Schema.Int,
  observedAt: Schema.DateFromString,
  updatedAt: Schema.DateTimeUtcFromString,
  source: Schema.URLFromString,
  checksum: Schema.Uint8ArrayFromBase64,
  labels: Schema.ReadonlySet(Schema.String),
  readings: Schema.Array(Reading),
});
