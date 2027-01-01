import * as Schema from "effect/Schema";

export const encodeUserId = (id: number) => ({
  id: Schema.encodeSync(Schema.FiniteFromString)(id),
});
