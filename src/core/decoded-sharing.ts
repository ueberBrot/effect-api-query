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

interface Walk {
  depth: number;
  readonly selected: Map<Container, Container | null>;
  readonly visited: Container[];
  readonly retained: Map<Container, boolean>;
}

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

const isPlainObject = (value: Container) => {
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
  value: Container,
  base: new (...args: never[]) => Instance
): value is Container & Instance =>
  Object.getPrototypeOf(value) === base.prototype;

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
  view.length <= maxComparedBytes &&
  (view.length !== 0 ||
    Result.isSuccess(Result.try(() => Uint8Array.prototype.values.call(view))));

const sameBytes = (previous: Uint8Array, incoming: Uint8Array) =>
  readableBytes(previous) &&
  readableBytes(incoming) &&
  previous.length === incoming.length &&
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

const selectValue = (
  previous: Container,
  incoming: Container,
  walk: Walk,
  share?: ShareNode
): Container | undefined => {
  const samePrototype =
    Object.getPrototypeOf(previous) === Object.getPrototypeOf(incoming);

  if (
    share !== undefined &&
    (Array.isArray(incoming) || isPlainObject(incoming))
  ) {
    return samePrototype
      ? shareContainer(previous, incoming, share)
      : undefined;
  }

  const same =
    sameBuiltIn(previous, incoming, walk) ??
    (samePrototype && sameData(previous, incoming, walk));

  return same ? previous : undefined;
};

const compareOnce = (
  walk: Walk,
  previous: unknown,
  incoming: Container,
  share?: ShareNode
): Container | undefined => {
  const known = walk.selected.get(incoming);

  if (known !== undefined) {
    return known ?? undefined;
  }

  if (!Predicate.isObjectOrArray(previous) || walk.depth > maxDepth) {
    return undefined;
  }

  if (previous === incoming) {
    walk.retained.set(incoming, true);

    return previous;
  }

  const start = walk.visited.length;
  walk.visited.push(incoming);
  walk.selected.set(incoming, null);

  walk.depth += 1;
  const result = selectValue(previous, incoming, walk, share);
  walk.depth -= 1;

  if (result === undefined) {
    for (const item of walk.visited.splice(start)) {
      walk.selected.delete(item);
    }
  } else {
    walk.selected.set(incoming, result);
  }

  return result;
};

const isSameValue: SameContent<boolean, unknown> = (previous, incoming, walk) =>
  Predicate.isObjectOrArray(previous) && Predicate.isObjectOrArray(incoming)
    ? compareOnce(walk, previous, incoming) === previous
    : Object.is(previous, incoming);

const visitLinks = (value: Container, visit: (item: unknown) => void) => {
  if (ArrayBuffer.isView(value)) {
    return (
      isExactly(value, Uint8Array) &&
      readableBytes(value) &&
      !hasExtraFields(value, value.length)
    );
  }

  if (value instanceof Map) {
    for (const [key, item] of Map.prototype.entries.call(value)) {
      visit(key);
      visit(item);
    }
  } else if (value instanceof Set) {
    for (const item of Set.prototype.values.call(value)) {
      visit(item);
    }
  }

  for (const key of Reflect.ownKeys(value)) {
    visit(ownDataProperty(value, key)?.value);
  }

  return true;
};

const resolveLinks = (
  { retained, selected }: Walk,
  candidate: Container,
  incoming: Container
) => {
  const used = new Set(selected.values());

  if (used.size !== selected.size) {
    return incoming;
  }

  const visit = (item: unknown) => {
    if (Predicate.isObjectOrArray(item)) {
      retained.set(item, false);
    }
  };

  for (const [value, identical] of retained) {
    const replacement = selected.get(value);

    if (replacement === undefined ? used.has(value) : replacement !== value) {
      return incoming;
    }

    const inspected = Result.try(() => visitLinks(value, visit));

    if (!Result.getOrElse(inspected, () => identical)) {
      return incoming;
    }
  }

  return candidate;
};

const shareDecodedData: ShareNode = (previous, incoming) => {
  if (!Predicate.isObjectOrArray(incoming)) {
    return incoming;
  }

  const walk: Walk = {
    depth: 0,
    selected: new Map(),
    visited: [],
    retained: new Map(),
  };

  const share: ShareNode = (oldValue, newValue) => {
    if (!Predicate.isObjectOrArray(newValue)) {
      return newValue;
    }

    const result = compareOnce(walk, oldValue, newValue, share);

    if (result !== undefined) {
      return result;
    }

    walk.retained.set(newValue, false);

    return newValue;
  };

  const result = compareOnce(walk, previous, incoming, share);

  if (result === undefined || result === incoming) {
    return result ?? incoming;
  }

  return resolveLinks(walk, result, incoming);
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
