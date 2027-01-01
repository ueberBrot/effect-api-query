import { oracleProperty } from "@tanstack/oracles";
import * as BigDecimal from "effect/BigDecimal";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";

import { corruptObservation } from "../fixtures/oracle-checkpoints";
import { fieldChecks, referenceChecks } from "../fixtures/sharing-oracle";

const types = ["decimal", "duration", "utc", "zoned"] as const;
const id = "effect-scalar-fields";

const example = {
  decimal: (n: number) => BigDecimal.make(BigInt(n), 1),
  duration: (n: number) => Duration.millis(n),
  utc: (n: number) => DateTime.makeUnsafe(n),
  zoned: (n: number) => DateTime.makeZonedUnsafe(n, { timeZone: "UTC" }),
};

const nativeField = {
  decimal: "value",
  duration: "value",
  utc: "epochMilliseconds",
  zoned: "_tag",
};

const owns = [
  "src/core/decoded-sharing.ts#sameEffectScalar",
  "src/core/decoded-sharing.ts#sameData",
  "src/core/decoded-sharing.ts#zoneName",
  "src/core/decoded-sharing.ts#dataFields",
  "src/core/decoded-sharing.ts#plainDateTime",
];

oracleProperty({
  owns,
  law: {
    statement:
      "Retain the old reference to a matching immutable Effect scalar. An extra, removed or shadowed field makes the incoming scalar and its enclosing Set authoritative.",
    authority: "ADR 0067 and Share decoded values, Know what is compared.",
    limits:
      "Decimal, duration, UTC and zoned records. Vary string, symbol and hidden fields, getters, values and prototype identity.",
  },
  ...fieldChecks(id, types, example, nativeField),
  calibrations: [
    corruptObservation(id, "decimal-added-root", {
      name: "dropped a new field on a decimal",
      checkpoint: "incoming",
      value: false,
    }),
    corruptObservation(id, "zoned-symbol-nested", {
      name: "shared stale zoned data through a Set",
      checkpoint: "reference",
      value: true,
    }),
  ],
});

const representation = "effect-scalar-representation";
const forms = ["plain", "frozen", "evaluated"] as const;

const readings = [
  { kind: "decimal", scale: 1, value: 150 },
  { kind: "decimal", scale: 0, value: 15 },
  { kind: "duration", unit: "millis", value: 15 },
  { kind: "duration", unit: "nanos", value: 15 },
  { kind: "utc", value: 15 },
  { kind: "zoned", zone: "America/New_York", value: 15 },
  { kind: "zoned", zone: "US/Eastern", value: 15 },
] as const;

type Reading = (typeof readings)[number];

const histories = readings.flatMap((first) =>
  readings.flatMap((second) =>
    first.kind === second.kind
      ? forms.flatMap((left) =>
          forms.map((right) => ({ first, second, left, right, nested: false }))
        )
      : []
  )
);

type History = (typeof histories)[number];

const same = ({ first, second }: History) => {
  if (first.kind === "decimal" && second.kind === "decimal") {
    return first.scale === second.scale && first.value === second.value;
  }

  if (first.kind === "zoned" && second.kind === "zoned") {
    return first.zone === second.zone && first.value === second.value;
  }

  return first.value === second.value;
};

const scalar = (input: Reading) => {
  switch (input.kind) {
    case "decimal": {
      return BigDecimal.make(BigInt(input.value), input.scale);
    }

    case "utc": {
      return DateTime.makeUnsafe(input.value);
    }

    case "zoned": {
      return DateTime.makeZonedUnsafe(input.value, { timeZone: input.zone });
    }

    case "duration": {
      return input.unit === "millis"
        ? Duration.millis(input.value)
        : Duration.nanos(BigInt(input.value) * 1_000_000n);
    }

    default: {
      throw new Error("Unknown unit");
    }
  }
};

const create = (input: Reading, form: (typeof forms)[number]) => {
  const value = scalar(input);

  if (form === "frozen") {
    return Object.freeze(value);
  }

  if (form === "evaluated") {
    if (BigDecimal.isBigDecimal(value)) {
      BigDecimal.normalize(value);
    } else if (DateTime.isDateTime(value)) {
      DateTime.toParts(value);
    } else {
      Duration.toMillis(value);
    }
  }

  return value;
};

const key = (reading: Reading) => {
  switch (reading.kind) {
    case "decimal": {
      return String(reading.scale);
    }

    case "utc": {
      return "utc";
    }

    case "zoned": {
      return reading.zone;
    }

    case "duration": {
      return reading.unit;
    }

    default: {
      throw new Error("Unknown unit");
    }
  }
};

oracleProperty({
  owns,
  law: {
    statement:
      "Decimal scale and time zone name are observable. Equivalent durations share across unit representations. Freezing a value or evaluating a derived field cannot make an equal refetch fail or lose its identity.",
    authority: "ADR 0067 and Share decoded values, Know what is compared.",
    limits:
      "Same-kind pairs, two scales representing 15, two aliases for the same zone and two duration units. Compare all combinations of untouched, frozen and evaluated records.",
  },
  histories: { enumerated: histories, states: [...types, ...forms] },
  label: ({ first, second, left, right }) =>
    [first.kind, key(first), key(second), left, right].join("-"),
  reached: ({ first, left, right }) => [...new Set([first.kind, left, right])],
  ...referenceChecks(
    representation,
    same,
    ({ first, second, left, right }, revision) =>
      revision === 1 ? create(first, left) : create(second, right)
  ),
  calibrations: [
    corruptObservation(representation, "decimal-1-1-frozen-plain", {
      name: "discarded a matching frozen decimal",
      checkpoint: "reference",
      value: false,
    }),
    corruptObservation(representation, "decimal-1-0-plain-plain", {
      name: "ignored a scale change",
      checkpoint: "reference",
      value: true,
    }),
  ],
});
