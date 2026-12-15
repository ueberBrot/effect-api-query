import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";

export class Authorization extends RpcMiddleware.Service<Authorization>()(
  "effect-api-query/tests/ServerLocalAuthorization",
  { error: Schema.Literal("unauthorized") }
) {}
