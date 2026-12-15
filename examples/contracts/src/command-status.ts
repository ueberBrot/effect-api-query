import * as Schema from "effect/Schema";

export const OperationId = Schema.String.check(Schema.isMaxLength(100));

export const CommandSteps = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 100 })
);

export class CommandStatus extends Schema.Class<
  CommandStatus,
  { readonly brand: unique symbol }
>("CommandStatus")({
  operationId: OperationId,
  state: Schema.Literals(["running", "completed", "cancelled"]),
  completedSteps: Schema.Int,
  totalSteps: Schema.Int,
}) {}
