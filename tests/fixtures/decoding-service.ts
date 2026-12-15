import * as Context from "effect/Context";

export class DecodingService extends Context.Service<
  DecodingService,
  { readonly suffix: string }
>()("DecodingService") {}
