import { Schema } from "effect";
import { RpcMiddleware } from "effect/rpc";

export class Authorization extends RpcMiddleware.Service<Authorization>()(
  "effect-api-query/tests/ServerLocalAuthorization",
  { error: Schema.Literal("unauthorized") }
) {}
