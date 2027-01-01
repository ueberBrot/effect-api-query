import * as BigDecimal from "effect/BigDecimal";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Equal from "effect/Equal";
import * as Hash from "effect/Hash";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type { RuntimeOptions } from "./configure";
import {
  isDenseArray,
  shareContainer,
  ownDataProperty,
} from "./container-sharing";
import type { Container, PlainObject, ShareNode } from "./container-sharing";
import { protectWrites, takeFetchedPolicy } from "./fetched-policy";

const maxDepth = 500;

/**
 * Past this depth, each pair of objects is compared once. Without the records, objects that are
 * reused or that refer to each other multiply the work at each level. Ordinary data rarely gets this
 * deep, so it does not pay for them.
 */
const recordedDepth = 12;

type Comparisons<Outcome> = Map<Container, Map<Container, Outcome>>;

interface Walk {
  depth: number;
  readonly verdicts: Comparisons<boolean>;
  readonly shared: Comparisons<unknown>;
}

/** While a pair is being compared, the record holds `pending`, which ends a cycle. */
const compareOnce = <Outcome>(
  walk: Walk,
  comparisons: Comparisons<Outcome>,
  previous: Container,
  incoming: Container,
  pending: Outcome,
  compare: (previous: Container, incoming: Container, walk: Walk) => Outcome
): Outcome => {
  if (walk.depth > maxDepth) {
    return pending;
  }

  const records =
    walk.depth > recordedDepth
      ? (comparisons.get(incoming) ?? new Map<Container, Outcome>())
      : undefined;

  if (records?.has(previous) === true) {
    return records.get(previous) ?? pending;
  }

  if (records !== undefined) {
    comparisons.set(incoming, records);
    records.set(previous, pending);
  }

  walk.depth += 1;
  const outcome = compare(previous, incoming, walk);
  walk.depth -= 1;
  records?.set(previous, outcome);

  return outcome;
};

const dataFields = (...keys: readonly string[]) => {
  const fields = new Set<PropertyKey>(keys);

  return (value: PlainObject) =>
    Reflect.ownKeys(value).every(
      (key) => fields.has(key) && ownDataProperty(value, key) !== undefined
    );
};

const plainDecimal = dataFields("value", "scale", "normalized");

const plainDuration = dataFields("value");
const plainUtc = dataFields("epochMilliseconds", "partsUtc");

const plainZoned = dataFields(
  "epochMilliseconds",
  "partsUtc",
  "zone",
  "adjustedEpochMilliseconds",
  "partsAdjusted"
);

const plainDateTime = (value: DateTime.DateTime & PlainObject) =>
  !Object.hasOwn(value, "_tag") &&
  (DateTime.isZoned(value) ? plainZoned(value) : plainUtc(value));

const zoneName = (value: DateTime.DateTime) =>
  DateTime.isZoned(value) ? DateTime.zoneToString(value.zone) : undefined;

const sameEffectScalar = (
  previous: PlainObject,
  incoming: PlainObject
): boolean | undefined => {
  if (BigDecimal.isBigDecimal(incoming)) {
    return (
      BigDecimal.isBigDecimal(previous) &&
      plainDecimal(previous) &&
      plainDecimal(incoming) &&
      previous.scale === incoming.scale &&
      previous.value === incoming.value
    );
  }

  if (Duration.isDuration(incoming)) {
    return (
      Duration.isDuration(previous) &&
      plainDuration(previous) &&
      plainDuration(incoming) &&
      Duration.equals(previous, incoming)
    );
  }

  return DateTime.isDateTime(incoming)
    ? DateTime.isDateTime(previous) &&
        plainDateTime(previous) &&
        plainDateTime(incoming) &&
        zoneName(previous) === zoneName(incoming) &&
        Equal.equals(previous, incoming)
    : undefined;
};

/** Their properties hold all of their state, so `Equal.equals` has nothing to add. */
const isTransparent = Predicate.or(Option.isOption, Result.isResult);

const isPlainObject = (value: PlainObject) => {
  const prototype: unknown = Object.getPrototypeOf(value);

  return prototype === Object.prototype || prototype === null;
};

const isSchemaInstance = (value: PlainObject) => {
  const prototype = Reflect.getPrototypeOf(value);

  return (
    Predicate.isObject(prototype) &&
    Schema.isSchema(ownDataProperty(prototype, "constructor")?.value)
  );
};

type SameContent<Outcome, Value = Container> = (
  previous: Value,
  incoming: Value,
  walk: Walk
) => Outcome;

const haveSameProperties = (
  previous: PlainObject,
  incoming: PlainObject,
  walk: Walk
) => {
  const keys = Reflect.ownKeys(incoming);

  return (
    keys.length === Reflect.ownKeys(previous).length &&
    keys.every((key) => {
      const old = ownDataProperty(previous, key);
      const next = ownDataProperty(incoming, key);

      return (
        old !== undefined &&
        next !== undefined &&
        old.enumerable === next.enumerable &&
        isSameValue(old.value, next.value, walk)
      );
    })
  );
};

const haveSameItems = (
  previous: ReadonlyMap<unknown, unknown> | ReadonlySet<unknown>,
  incoming: ReadonlyMap<unknown, unknown> | ReadonlySet<unknown>,
  walk: Walk
) =>
  previous.size === incoming.size &&
  isSameValue([...previous], [...incoming], walk);

/** A subclass can add state that the comparison of its base class ignores. */
const isExactly = <Instance>(
  value: unknown,
  base: new (...args: never[]) => Instance
): value is Instance => Object.getPrototypeOf(value) === base.prototype;

type BuiltIn =
  | Date
  | URL
  | Uint8Array
  | ReadonlyMap<unknown, unknown>
  | ReadonlySet<unknown>;

const hasExtraFields = (value: BuiltIn, expected = 0) =>
  Reflect.ownKeys(value).length !== expected;

const maxComparedBytes = 65_536;

const readableBytes = (view: Uint8Array) =>
  !Object.hasOwn(view, "length") &&
  (view.length !== 0 ||
    Result.isSuccess(Result.try(() => Uint8Array.prototype.values.call(view))));

const sameBytes = (previous: Uint8Array, incoming: Uint8Array) =>
  readableBytes(previous) &&
  readableBytes(incoming) &&
  previous.length === incoming.length &&
  incoming.length <= maxComparedBytes &&
  Uint8Array.prototype.every.call(
    previous,
    (byte, index) => byte === incoming[index]
  ) &&
  !hasExtraFields(previous, previous.length) &&
  !hasExtraFields(incoming, incoming.length);

const sameBuiltIn: SameContent<boolean | undefined> = (
  previous,
  incoming,
  walk
) => {
  if (isExactly(previous, Date) && isExactly(incoming, Date)) {
    return (
      !hasExtraFields(previous) &&
      !hasExtraFields(incoming) &&
      Object.is(previous.getTime(), incoming.getTime())
    );
  }

  if (isExactly(previous, URL) && isExactly(incoming, URL)) {
    return (
      !hasExtraFields(previous) &&
      !hasExtraFields(incoming) &&
      previous.href === incoming.href
    );
  }

  if (isExactly(previous, Uint8Array) && isExactly(incoming, Uint8Array)) {
    return sameBytes(previous, incoming);
  }

  return (isExactly(previous, Map) && isExactly(incoming, Map)) ||
    (isExactly(previous, Set) && isExactly(incoming, Set))
    ? !hasExtraFields(previous) &&
        !hasExtraFields(incoming) &&
        haveSameItems(previous, incoming, walk)
    : undefined;
};

const hasDataMethod = (
  value: PlainObject,
  key: typeof Equal.symbol | typeof Hash.symbol
) => {
  let owner: unknown = value;

  while (Predicate.isObject(owner) && !Object.hasOwn(owner, key)) {
    owner = Reflect.getPrototypeOf(owner);
  }

  return (
    Predicate.isObject(owner) &&
    Predicate.isFunction(ownDataProperty(owner, key)?.value)
  );
};

const sameData: SameContent<boolean> = (previous, incoming, walk) => {
  if (!Predicate.isObject(previous) || !Predicate.isObject(incoming)) {
    return (
      isDenseArray(previous) &&
      isDenseArray(incoming) &&
      previous.length === incoming.length &&
      previous.every((item, index) => isSameValue(item, incoming[index], walk))
    );
  }

  const sameScalar = sameEffectScalar(previous, incoming);

  if (sameScalar !== undefined) {
    return sameScalar;
  }

  if (Equal.symbol in incoming && !Redacted.isRedacted(incoming)) {
    return (
      haveSameProperties(previous, incoming, walk) &&
      (isTransparent(incoming) ||
        (hasDataMethod(incoming, Equal.symbol) &&
          hasDataMethod(incoming, Hash.symbol) &&
          Equal.equals(previous, incoming)))
    );
  }

  return (
    (isPlainObject(incoming) || isSchemaInstance(incoming)) &&
    haveSameProperties(previous, incoming, walk)
  );
};

const isSameObject: SameContent<boolean> = (previous, incoming, walk) =>
  sameBuiltIn(previous, incoming, walk) ??
  (Object.getPrototypeOf(previous) === Object.getPrototypeOf(incoming) &&
    sameData(previous, incoming, walk));

const isSameValue: SameContent<boolean, unknown> = (previous, incoming, walk) =>
  Object.is(previous, incoming) ||
  (Predicate.isObjectOrArray(previous) &&
    Predicate.isObjectOrArray(incoming) &&
    compareOnce(walk, walk.verdicts, previous, incoming, false, isSameObject));

const shareDecodedData: ShareNode = (previous, incoming) => {
  const walk: Walk = { depth: 0, verdicts: new Map(), shared: new Map() };

  const shareChildren = (oldValue: Container, newValue: Container) =>
    shareContainer(oldValue, newValue, share);

  const share: ShareNode = (oldValue, newValue) => {
    if (Object.is(oldValue, newValue)) {
      return oldValue;
    }

    if (
      !Predicate.isObjectOrArray(oldValue) ||
      !Predicate.isObjectOrArray(newValue) ||
      Object.getPrototypeOf(oldValue) !== Object.getPrototypeOf(newValue)
    ) {
      return newValue;
    }

    if (Array.isArray(newValue) || isPlainObject(newValue)) {
      return compareOnce(
        walk,
        walk.shared,
        oldValue,
        newValue,
        newValue,
        shareChildren
      );
    }

    return isSameValue(oldValue, newValue, walk) ? oldValue : newValue;
  };

  return share(previous, incoming);
};

const isShareNode = (policy: unknown): policy is ShareNode =>
  Predicate.isFunction(policy);

const applySharingPolicy = (
  policy: unknown,
  previous: unknown,
  incoming: unknown
): unknown => {
  if (policy === false) {
    return incoming;
  }

  return isShareNode(policy)
    ? policy(previous, incoming)
    : shareDecodedData(previous, incoming);
};

const shareFetchedData = (options: RuntimeOptions): ShareNode => {
  const explicit = Object.hasOwn(options, "structuralSharing");
  const override = options["structuralSharing"];

  return function share(this: RuntimeOptions, previous, incoming) {
    const fetched = Predicate.isObjectOrArray(incoming)
      ? takeFetchedPolicy(this, incoming)
      : undefined;

    const shared = applySharingPolicy(
      explicit ? override : fetched?.policy,
      previous,
      incoming
    );

    return fetched?.finish ? fetched.finish(shared) : shared;
  };
};

export const withDecodedSharing = (
  options: RuntimeOptions,
  view: "buffered" | "live" = "buffered"
): RuntimeOptions => ({
  ...options,
  ...(view === "buffered" && protectWrites(options)),
  structuralSharing: shareFetchedData(options),
});
