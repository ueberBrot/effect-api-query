import * as Schema from "effect/Schema";

import { Holder } from "./holder.ts";

export class OwnedHolder extends Holder.extend<
  OwnedHolder,
  { readonly brand: unique symbol }
>("OwnedHolder")({ owner: Schema.String }) {}
