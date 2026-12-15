import * as Schema from "effect/Schema";

import { directoryLimits, User } from "./user.ts";

export const DirectoryFirstPage = Schema.Array(User).check(
  Schema.isMaxLength(directoryLimits.previewSize)
);

export const UserPageInput = {
  cursor: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  pageSize: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: directoryLimits.maxPageSize })
  ),
};

export class UserPage extends Schema.Class<
  UserPage,
  { readonly brand: unique symbol }
>("UserPage")({
  nextCursor: Schema.NullOr(Schema.Int),
  total: Schema.Int,
  users: Schema.Array(User).check(
    Schema.isMaxLength(directoryLimits.maxPageSize)
  ),
}) {}
