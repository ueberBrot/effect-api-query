import { Context } from "effect";

export class DecodingService extends Context.Service<
  DecodingService,
  { readonly suffix: string }
>()("DecodingService") {}
