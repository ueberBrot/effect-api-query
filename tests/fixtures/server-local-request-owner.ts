import * as Context from "effect/Context";

export class RequestOwner extends Context.Service<
  RequestOwner,
  { readonly name: string }
>()("effect-api-query/tests/ServerLocalRequestOwner") {}
