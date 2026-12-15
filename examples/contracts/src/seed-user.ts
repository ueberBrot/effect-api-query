import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { UserLocale, UserName } from "./user.ts";

export class SeedUser extends Schema.Class<
  SeedUser,
  { readonly brand: unique symbol }
>("SeedUser")({
  locale: UserLocale.pipe(
    Schema.optionalKey,
    Schema.withConstructorDefault(Effect.succeed("en"))
  ),
  name: UserName,
}) {}

export const UserWriteInput = Schema.Struct(SeedUser.fields);
