import { Context } from "effect";

export class RequestOwner extends Context.Service<
  RequestOwner,
  { readonly name: string }
>()("effect-api-query/tests/ServerLocalRequestOwner") {}
