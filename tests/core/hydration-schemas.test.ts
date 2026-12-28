import { expect, it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

import {
  createContractHydrationRegistry,
  createRpcQueryUtils,
} from "#effect-api-query";

import { makeUnusedRpcClient } from "../fixtures/effect-rpc";
import { roundTripJson } from "../fixtures/hydration";
import { makeQueryClient } from "../fixtures/query-cache";

type ValueCodec = Schema.Codec<unknown>;

class Visit extends Schema.Class<Visit, { readonly brand: unique symbol }>(
  "Visit"
)({ at: Schema.BigInt }) {
  readonly source = "browser";
}

const UnescapedKey = Schema.String.check(
  Schema.makeFilter((key) => JSON.stringify(key) === `"${key}"`, {
    description: "JSON.parse in V8 13.6 mixes up short keys that it unescapes",
  })
);

const LeafName = Schema.Literals([
  "string",
  "positive integer",
  "bigint",
  "boolean",
  "null",
  "undefined",
  "date",
  "class",
]);

const leafCodecs: Readonly<Record<typeof LeafName.Type, ValueCodec>> = {
  string: Schema.String,
  "positive integer": Schema.Int.check(Schema.isGreaterThan(0)),
  bigint: Schema.BigInt,
  boolean: Schema.Boolean,
  null: Schema.Null,
  undefined: Schema.Undefined,
  date: Schema.Date,
  class: Visit,
};

const leaves = Arbitrary.map(
  Arbitrary.schema(LeafName),
  (name) => leafCodecs[name]
);

const CompositeName = Schema.Literals([
  "leaf",
  "union",
  "undefinedOr",
  "struct",
  "array",
  "record",
]);

const composites = (members: Arbitrary.Arbitrary<ValueCodec>) =>
  Arbitrary.map(
    Arbitrary.all({
      name: Arbitrary.schema(CompositeName),
      first: members,
      second: members,
      leaf: leaves,
    }),
    ({ name, first, second, leaf }) => {
      const codecs: Readonly<Record<typeof name, ValueCodec>> = {
        leaf,
        union: Schema.Union([first, second, leaf]),
        undefinedOr: Schema.UndefinedOr(first),
        struct: Schema.Struct({ first, second: Schema.optionalKey(second) }),
        array: Schema.Array(first),
        record: Schema.StructWithRest(Schema.Struct({ id: leaf }), [
          Schema.Record(UnescapedKey, Schema.Union([first, leaf])),
        ]),
      };

      return codecs[name];
    }
  );

const contracts = Arbitrary.flatMap(composites(composites(leaves)), (success) =>
  Arbitrary.map(Arbitrary.schema(success), (generated) => ({
    success,
    value: Schema.decodeUnknownSync(Schema.toType(success))(generated),
  }))
);

it.effect.prop(
  "restores the cached value of any contract Schema after a JSON round trip",
  { contract: contracts },
  ({ contract: { success, value } }) =>
    Effect.gen(function* restoresAnySchema() {
      const cached = value === undefined ? null : value;
      const group = RpcGroup.make(Rpc.make("read", { success }));
      const client = makeUnusedRpcClient(group);
      const key = createRpcQueryUtils(group, { client }).read.queryKey();
      const server = yield* makeQueryClient();
      const browser = yield* makeQueryClient();
      server.setQueryData(key, cached);
      yield* roundTripJson(
        createContractHydrationRegistry(group),
        server,
        browser
      );
      expect(browser.getQueryState(key)?.data).toStrictEqual(cached);
    }),
  { arbitrary: { runs: 200 } }
);
