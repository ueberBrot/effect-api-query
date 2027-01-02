import * as Predicate from "effect/Predicate";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import type { JsonValue } from "#effect-api-query";

import { sparseArray, cyclicList } from "./array-values";

export const isCanonical = (value: JsonValue): boolean => {
  if (Array.isArray(value)) {
    return Object.isFrozen(value) && value.every(isCanonical);
  }

  if (Predicate.isObject(value)) {
    return Object.isFrozen(value) && Object.values(value).every(isCanonical);
  }

  return !Object.is(value, -0);
};

export const isJson = Schema.is(Schema.Json);

const inheritedSparse = () => {
  const result = sparseArray();
  const inheritedArrayPrototype = { 0: "inherited" };
  Object.setPrototypeOf(inheritedArrayPrototype, Array.prototype);
  Object.setPrototypeOf(result, inheritedArrayPrototype);

  return result;
};

const cycle = () => {
  interface Cycle {
    self?: Cycle;
  }

  const record: Cycle = {};
  record.self = record;

  return record;
};

const makeCallback = () => () => 1;

export const invalidKeyValues = {
  nan: () => Number.NaN,
  positive: () => Number.POSITIVE_INFINITY,
  negative: () => Number.NEGATIVE_INFINITY,
  bigint: () => 1n,
  symbol: () => Symbol("invalid"),
  callback: makeCallback,
  callableRecord: () => {
    const fn = makeCallback();
    Object.setPrototypeOf(fn, null);

    return fn;
  },
  reservedConstructor: () => ({ nested: [{ constructor: null }] }),
  reservedPrototype: () => ({ nested: [{ ["__proto__"]: null }] }),
  sparse: sparseArray,
  inherited: inheritedSparse,
  cycle,
  circular: cyclicList,
  date: () => new Date(0),
  map: () => new Map(),
  bytes: () => new Uint8Array([1, 3]),
  missing: () => [undefined],
};

const Construction = Rpc.make("errors.construction", {
  payload: { secret: Schema.Literal("expected") },
});

export const encodingFailure = new Error("encoding failed");

const FailingEncoding = Schema.String.pipe(
  Schema.decodeTo(
    Schema.String,
    SchemaTransformation.transform<string, string>({
      decode: (value) => value,
      encode: () => {
        throw encodingFailure;
      },
    })
  )
);

const Encoding = Rpc.make("errors.encoding", {
  payload: FailingEncoding,
});

export const keyErrors = RpcGroup.make(Construction, Encoding);
