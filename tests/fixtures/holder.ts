import * as Schema from "effect/Schema";

export class Holder extends Schema.Class<
  Holder,
  { readonly brand: unique symbol }
>("Holder")({ id: Schema.BigInt }) {
  readonly label = `holder-${this.id}`;
}
