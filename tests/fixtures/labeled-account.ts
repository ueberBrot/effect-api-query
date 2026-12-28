import * as Schema from "effect/Schema";

export class LabeledAccount extends Schema.Class<
  LabeledAccount,
  { readonly brand: unique symbol }
>("LabeledAccount")({
  id: Schema.BigInt,
}) {
  readonly label = `account ${this.id}`;
}
