import type { QueryFunctionContext } from "@tanstack/query-core";
import * as BigDecimal from "effect/BigDecimal";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type { RuntimeOptions } from "./configure";
import { isDenseArray, shareContainer } from "./container-sharing";
import type { Container, PlainObject, ShareNode } from "./container-sharing";
import { findQuery } from "./query-entry";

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

const zoneName = (value: unknown) =>
  DateTime.isDateTime(value) && DateTime.isZoned(value)
    ? DateTime.zoneToString(value.zone)
    : undefined;

/** `Equal.equals` ignores the name of a time zone and the scale of a decimal. */
const sameEffectScalar = (
  previous: unknown,
  incoming: unknown
): boolean | undefined => {
  if (BigDecimal.isBigDecimal(previous) && BigDecimal.isBigDecimal(incoming)) {
    return (
      previous.scale === incoming.scale && Equal.equals(previous, incoming)
    );
  }

  return DateTime.isDateTime(incoming) || Duration.isDuration(incoming)
    ? zoneName(previous) === zoneName(incoming) &&
        Equal.equals(previous, incoming)
    : undefined;
};

/** Their properties hold all of their state, so `Equal.equals` has nothing to add. */
const isTransparent = Predicate.or(Option.isOption, Result.isResult);

const isPlainObject = (value: PlainObject) => {
  const prototype: unknown = Object.getPrototypeOf(value);

  return prototype === Object.prototype || prototype === null;
};

const isSchemaInstance = (value: PlainObject) =>
  Schema.isSchema(value.constructor);

type SameContent<Outcome> = (
  previous: unknown,
  incoming: unknown,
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
    keys.every(
      (key) =>
        Object.hasOwn(previous, key) &&
        isSameValue(previous[key], incoming[key], walk)
    )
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
): value is Instance =>
  value instanceof base && Object.getPrototypeOf(value) === base.prototype;

const hasOwnState = (
  value: Date | ReadonlyMap<unknown, unknown> | ReadonlySet<unknown>
) => Reflect.ownKeys(value).length > 0;

const sameBuiltIn: SameContent<boolean | undefined> = (
  previous,
  incoming,
  walk
) => {
  if (isExactly(previous, Date) && isExactly(incoming, Date)) {
    return (
      Object.is(previous.getTime(), incoming.getTime()) &&
      !hasOwnState(previous) &&
      !hasOwnState(incoming)
    );
  }

  if (isExactly(previous, URL) && isExactly(incoming, URL)) {
    return previous.href === incoming.href;
  }

  if (isExactly(previous, Uint8Array) && isExactly(incoming, Uint8Array)) {
    return Equal.equals(previous, incoming);
  }

  return (isExactly(previous, Map) && isExactly(incoming, Map)) ||
    (isExactly(previous, Set) && isExactly(incoming, Set))
    ? !hasOwnState(previous) &&
        !hasOwnState(incoming) &&
        haveSameItems(previous, incoming, walk)
    : undefined;
};

const sameData: SameContent<boolean> = (previous, incoming, walk) => {
  if (!Predicate.isObject(previous) || !Predicate.isObject(incoming)) {
    return (
      Array.isArray(previous) &&
      Array.isArray(incoming) &&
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

  if (Equal.isEqual(incoming) && !Redacted.isRedacted(incoming)) {
    return (
      haveSameProperties(previous, incoming, walk) &&
      (isTransparent(incoming) || Equal.equals(previous, incoming))
    );
  }

  return (
    (isPlainObject(incoming) || isSchemaInstance(incoming)) &&
    haveSameProperties(previous, incoming, walk)
  );
};

const isSameObject: SameContent<boolean> = (previous, incoming, walk) =>
  sameBuiltIn(previous, incoming, walk) ?? sameData(previous, incoming, walk);

const isSameValue: SameContent<boolean> = (previous, incoming, walk) =>
  Object.is(previous, incoming) ||
  (Predicate.isObjectOrArray(previous) &&
    Predicate.isObjectOrArray(incoming) &&
    Object.getPrototypeOf(previous) === Object.getPrototypeOf(incoming) &&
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

interface FetchedPolicy {
  readonly policy: unknown;
  readonly finish: ((value: unknown) => unknown) | undefined;
}

const fetchedPolicies = new WeakMap<object, WeakMap<object, FetchedPolicy>>();

export const markFetched = <Data>(
  context: QueryFunctionContext,
  data: Data,
  finish?: (value: unknown) => unknown
): Data => {
  if (Predicate.isObjectOrArray(data)) {
    const { query, structuralSharing } = findQuery(context);

    if (query !== undefined) {
      const records =
        fetchedPolicies.get(data) ?? new WeakMap<object, FetchedPolicy>();

      records.set(query.options, { policy: structuralSharing, finish });
      fetchedPolicies.set(data, records);
    }
  }

  return data;
};

/** Skips getters, because Query Core reads nothing when sharing is off. */
const ownValue = (
  container: RuntimeOptions | readonly unknown[],
  key: PropertyKey
): unknown => Object.getOwnPropertyDescriptor(container, key)?.value;

const takeFetchedPolicy = (
  options: RuntimeOptions,
  data: unknown
): FetchedPolicy | undefined => {
  const ownPages = Predicate.isObject(data)
    ? ownValue(data, "pages")
    : undefined;

  const pages = Array.isArray(ownPages)
    ? Array.from({ length: ownPages.length }, (_, index) =>
        ownValue(ownPages, index)
      )
    : [];

  let policy: FetchedPolicy | undefined;

  for (const value of [data, ...pages]) {
    if (Predicate.isObjectOrArray(value)) {
      const records = fetchedPolicies.get(value);
      policy ??= records?.get(options);
      records?.delete(options);
    }
  }

  return policy;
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
    const fetched = takeFetchedPolicy(this, incoming);

    const shared = applySharingPolicy(
      explicit ? override : fetched?.policy,
      previous,
      incoming
    );

    return fetched?.finish ? fetched.finish(shared) : shared;
  };
};

export const withDecodedSharing = (
  options: RuntimeOptions
): RuntimeOptions => ({
  ...options,
  structuralSharing: shareFetchedData(options),
});
