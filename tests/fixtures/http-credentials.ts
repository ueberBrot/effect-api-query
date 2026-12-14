import { Context } from "effect";

export class Credentials extends Context.Service<
  Credentials,
  { readonly token: string }
>()("HttpExecution/Credentials") {}
