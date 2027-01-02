import { oracleProperty } from "@tanstack/oracles";
import * as BigDecimal from "effect/BigDecimal";
import * as Equal from "effect/Equal";
import * as Hash from "effect/Hash";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";

import { cyclicList } from "../fixtures/array-values";
import { DecodedRecord } from "../fixtures/decoded-record";
import { weight, unreadable, opaqueChild } from "../fixtures/decoded-sharing";
import { corruptObservation } from "../fixtures/oracle-checkpoints";
import {
  fieldChecks,
  placedChecks,
  withPrototype,
} from "../fixtures/sharing-oracle";

const id = "record-fields";

const types = [
  "record",
  "dictionary",
  "array",
  "class",
  "option",
  "success",
  "failure",
  "constructor-field",
  "equal-field",
] as const;

const record = (value: number) => ({ value });
const instance = (value: number) => new DecodedRecord({ value });

const examples = {
  record,
  dictionary: (value: number) => withPrototype(record(value), null),
  array: (value: number) => [value],
  class: instance,
  option: Option.some,
  success: Result.succeed,
  failure: Result.fail,
  "constructor-field": instance,
  "equal-field": record,
};

const access = {
  record: "value",
  dictionary: "value",
  array: "0",
  class: "value",
  option: "value",
  success: "success",
  failure: "failure",
  "constructor-field": "constructor",
  "equal-field": Equal.symbol,
};

const owns = [
  "src/core/decoded-sharing.ts#isSchemaInstance",
  "src/core/decoded-sharing.ts#hasDataMethod",
  "src/core/decoded-sharing.ts#isTransparent",
  "src/core/decoded-sharing.ts#haveSameProperties",
  "src/core/decoded-sharing.ts#sameData",
  "src/core/decoded-sharing.ts#isSameValue",
  "src/core/container-sharing.ts#shareContainer",
  "src/core/decoded-sharing.ts#share",
];

oracleProperty({
  owns: [
    ...owns,
    "src/core/container-sharing.ts#ownDataProperty",
    "src/core/container-sharing.ts#isEnumerableDataProperty",
    "src/core/container-sharing.ts#isDenseArray",
    "src/core/container-sharing.ts#plainKeys",
  ],
  law: {
    statement:
      "Reuse an equal record or array. A changed own field must reach the cache. An application getter is opaque and must never run when the cache compares two values.",
    authority:
      "ADR 0067 permits reuse only when every field can be compared. Share decoded values, Know what is compared.",
    limits:
      "Two generated query writes, at the root or inside a Set. Includes null prototypes, Schema classes, both Result variants and Option. Shadowed fields include constructor and the Equal method.",
  },
  ...fieldChecks(id, types, examples, access),
  calibrations: [
    corruptObservation(id, "option-hidden-nested", {
      name: "ignored a hidden change in an Option",
      checkpoint: "reference",
      value: true,
    }),
    corruptObservation(id, "dictionary-same-root", {
      name: "replaced an equal dictionary",
      checkpoint: "reference",
      value: false,
    }),
  ],
});

const valueId = "decoded-state";

const opaquePrototype = Object.freeze({});

const shadowedMethod = (method: typeof Equal.symbol | typeof Hash.symbol) => {
  const prototype = Object.defineProperty(
    {
      [Equal.symbol]: () => true,
      [Hash.symbol]: () => 1,
    },
    method,
    unreadable
  );

  return () => withPrototype({}, prototype);
};

const incompleteProtocol = { [Equal.symbol]: () => true };

const containers = {
  "missing-hash": () => withPrototype(record(1), incompleteProtocol),
  "inherited-equal": shadowedMethod(Equal.symbol),
  "inherited-hash": shadowedMethod(Hash.symbol),
  "same-cycle": () => Option.some(cyclicList()),
  "paired-accessor": (n: number) =>
    n === 1
      ? { value: undefined }
      : Object.defineProperty({}, "value", {
          enumerable: true,
          get: () => {},
          set: () => {
            throw new Error("set an application field");
          },
        }),

  "stable-reference": () => [opaqueChild],
  "frozen-decimal": () => Option.some(Object.freeze(BigDecimal.make(0n, 0))),
  "same-private": () => weight("g"),
  "changed-private": (n: number) => weight(n === 1 ? "g" : "oz"),
  redacted: () => Redacted.make(1),
  unknown: () => withPrototype(record(1), opaquePrototype),
  "undefined-value": (n: number) =>
    Option.some(n === 1 ? undefined : record(1)),
  "null-value": (n: number) => Option.some(n === 1 ? null : record(1)),
  "changed-visibility": (n: number) =>
    Object.defineProperty(instance(1), "value", { enumerable: n === 1 }),
  "undefined-field": (n: number) => ({ [String(n)]: undefined }),
  "not-array": (n: number) =>
    n === 1 ? withPrototype({ "0": 1 }, Array.prototype) : [1],
  "not-record": (n: number) =>
    n === 1
      ? withPrototype([1], Object.prototype)
      : Object.defineProperty({ "0": 1 }, "length", { value: 1 }),
};

const equivalent = [
  "stable-reference",
  "frozen-decimal",
  "same-private",
] as const;

const variations = [
  ...equivalent,
  "missing-hash",
  "inherited-equal",
  "inherited-hash",
  "same-cycle",
  "paired-accessor",
  "changed-private",
  "redacted",
  "unknown",
  "null-value",
  "undefined-value",
  "changed-visibility",
  "undefined-field",
  "not-array",
  "not-record",
] as const;

oracleProperty({
  owns,
  law: {
    statement:
      "Keep an identical child even if it cannot be enumerated. Preserve matching amounts and private state verified by Equal. Replace opaque values, changed fields and changes of container kind, even when the enumerable entries match.",
    authority:
      "ADR 0067, Share decoded values, Compare private fields and Know what is compared.",
    limits:
      "Root values and elements of a Set. One reused object rejects enumeration. Other pairs include cycles inside an Option, hidden values, private units, protocol getters on the prototype, a setter and array-like records.",
  },
  ...placedChecks(valueId, variations, equivalent, containers),
  calibrations: [
    corruptObservation(valueId, "changed-private", {
      name: "ignored a private unit",
      checkpoint: "incoming",
      value: false,
    }),
    corruptObservation(valueId, "set-redacted", {
      name: "compared a hidden value by its fields",
      checkpoint: "reference",
      value: true,
    }),
  ],
});
