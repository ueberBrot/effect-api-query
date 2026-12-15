import * as Context from "effect/Context";

export class Credentials extends Context.Service<
  Credentials,
  { readonly token: string }
>()("HttpExecution/Credentials") {}
