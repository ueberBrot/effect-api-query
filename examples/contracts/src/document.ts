import { Schema } from "effect";

export class Document extends Schema.Class<
  Document,
  { readonly brand: unique symbol }
>("Document")({
  title: Schema.String,
  revision: Schema.Int,
}) {}
