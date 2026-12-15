import * as Schema from "effect/Schema";

export const directoryLimits = {
  nameLength: 128,
  localeLength: 32,
  revisionLength: 64,
  users: 128,
  previewSize: 16,
  maxPageSize: 100,
} as const;

export const UserLocale = Schema.String.check(
  Schema.isMaxLength(directoryLimits.localeLength)
);

export const UserName = Schema.String.check(
  Schema.isMaxLength(directoryLimits.nameLength)
);

export const UserIdentity = {
  id: Schema.Int,
  revision: Schema.NonEmptyString.check(
    Schema.isMaxLength(directoryLimits.revisionLength)
  ),
} as const;

export class User extends Schema.Class<User, { readonly brand: unique symbol }>(
  "User"
)({
  ...UserIdentity,
  locale: UserLocale,
  name: UserName,
}) {}
