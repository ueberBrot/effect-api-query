import { Reading } from "@effect-api-query/contracts";
import { schemaStructuralSharing } from "@ueberbrot/effect-api-query/advanced";
import * as Schema from "effect/Schema";

export const shareReadings = schemaStructuralSharing(Reading, {
  equivalence: Schema.toEquivalence(Reading),
});
