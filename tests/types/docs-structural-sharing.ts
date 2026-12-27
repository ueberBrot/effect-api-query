import { Equal, Hash, Schema } from "effect";

export class Weight
  extends Schema.Class<Weight, { readonly brand: unique symbol }>("Weight")({
    grams: Schema.Finite,
  })
  implements Equal.Equal
{
  #unit = "g";

  shownIn(unit: string) {
    const weight = new Weight(this);
    weight.#unit = unit;
    return weight;
  }

  [Hash.symbol]() {
    return Hash.string(`${this.grams} ${this.#unit}`);
  }

  [Equal.symbol](that: unknown) {
    return (
      that instanceof Weight &&
      that.grams === this.grams &&
      that.#unit === this.#unit
    );
  }
}

export class Reading extends Schema.Class<
  Reading,
  { readonly brand: unique symbol }
>("Reading")({
  id: Schema.Int,
  observedAt: Schema.DateFromString,
  values: Schema.ReadonlyMap(Schema.String, Schema.Int),
  labels: Schema.ReadonlySet(Schema.String),
  note: Schema.OptionFromNullOr(Schema.String),
}) {}

export const Snapshot = Schema.Struct({
  revision: Schema.Int,
  readings: Schema.Array(Reading),
});

const isSnapshot = Schema.is(Snapshot);
const sameSnapshot = Schema.toEquivalence(Snapshot);

export const shareSnapshot = (previous: unknown, incoming: unknown) =>
  isSnapshot(previous) &&
  isSnapshot(incoming) &&
  sameSnapshot(previous, incoming)
    ? previous
    : incoming;
