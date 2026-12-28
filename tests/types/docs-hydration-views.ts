import { Schema, SchemaTransformation } from "effect";
import { HttpApiSchema } from "effect/http-api";

import { Profile } from "./docs-hydration-rich.ts";

const UndefinedElement = Schema.Struct({
  _tag: Schema.Literal("Undefined"),
}).pipe(
  Schema.decodeTo(
    Schema.Undefined,
    SchemaTransformation.transform({
      decode: () => undefined,
      encode: () => ({ _tag: "Undefined" as const }),
    })
  )
);

export const HistoryElement = Schema.Union([
  Profile,
  Schema.Null,
  UndefinedElement,
]);

export class Cursor extends Schema.Class<
  Cursor,
  { readonly brand: unique symbol }
>("Cursor")({
  offset: Schema.BigIntFromString,
}) {
  isStart(): boolean {
    return this.offset === 0n;
  }
}

export const ProfilePage = Schema.Struct({
  rows: Schema.Array(Profile),
  next: Schema.NullOr(Schema.Finite),
});

export class ArchivedProfile extends Schema.Class<
  ArchivedProfile,
  { readonly brand: unique symbol }
>("ArchivedProfile")({
  archived: Schema.Literal(true),
  name: Schema.String,
  credits: Schema.BigIntFromString,
}) {
  summary(): string {
    return `${this.name}: ${this.credits} archived credits`;
  }
}

export const DecodedHeaders = Schema.Struct({
  "x-version": Schema.FiniteFromString,
});
const wrapBody = <A, I>(body: Schema.Codec<A, I>) =>
  Schema.Struct({ body, headers: DecodedHeaders }).pipe(
    Schema.decodeTo(
      Schema.toType(HttpApiSchema.WithHeaders(body, DecodedHeaders)),
      SchemaTransformation.transform({
        decode: HttpApiSchema.withHeaders,
        encode: ({ body, headers }) => ({ body, headers }),
      })
    )
  );
export const WrappedElement = wrapBody(HistoryElement);
export const BufferedProfile = Schema.Union([
  wrapBody(Profile),
  wrapBody(ArchivedProfile),
]);
export const ProfileMetadata = Schema.Struct({
  data: BufferedProfile,
  status: Schema.Finite,
  headers: Schema.Record(Schema.String, Schema.String),
});
