import * as Schema from "effect/Schema";
import { TaggedError as taggedErrorClass } from "effect/Schema";

export class DiagnosticFailure extends taggedErrorClass<
  DiagnosticFailure,
  { readonly brand: unique symbol }
>()("DiagnosticFailure", {
  reason: Schema.Literal("requested-failure"),
}) {
  // fallow-ignore-next-line unused-class-member
  override get message(): string {
    return this.reason;
  }
}
