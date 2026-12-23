import type { QueryFunctionContext } from "@tanstack/query-core";
import * as BigDecimal from "effect/BigDecimal";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Equal from "effect/Equal";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import type { RuntimeOptions } from "./configure";
import { shareArray, sharePlainObject } from "./container-sharing";
import type {
  ContainerInspector,
  PlainObject,
  ShareNode,
} from "./container-sharing";

const maxDepth = 500;

const isEffectScalar = Predicate.or(
  Predicate.or(DateTime.isDateTime, Duration.isDuration),
  BigDecimal.isBigDecimal
);

const isSchemaInstance = (value: PlainObject) =>
  Schema.isSchema(value.constructor);

type SameContent<Result> = (
  previous: unknown,
  incoming: unknown,
  depth: number
) => Result;

const haveSameProperties = (
  previous: PlainObject,
  incoming: PlainObject,
  depth: number
) => {
  const keys = Reflect.ownKeys(incoming);

  return (
    keys.length === Reflect.ownKeys(previous).length &&
    keys.every(
      (key) =>
        Object.hasOwn(previous, key) &&
        isSameValue(previous[key], incoming[key], depth)
    )
  );
};

const haveSameItems = (
  previous: ReadonlyMap<unknown, unknown> | ReadonlySet<unknown>,
  incoming: ReadonlyMap<unknown, unknown> | ReadonlySet<unknown>,
  depth: number
) =>
  previous.size === incoming.size &&
  isSameValue([...previous], [...incoming], depth);

/** A subclass can add state that the comparison of its base class ignores. */
const isExactly = <Instance>(
  value: unknown,
  base: new (...args: never[]) => Instance
): value is Instance =>
  value instanceof base && Object.getPrototypeOf(value) === base.prototype;

const isDenseArray = (value: readonly unknown[]): boolean =>
  Object.getPrototypeOf(value) === Array.prototype &&
  Object.keys(value).length === value.length;

const sameBuiltIn: SameContent<boolean | undefined> = (
  previous,
  incoming,
  depth
) => {
  if (isExactly(previous, Date) && isExactly(incoming, Date)) {
    return Object.is(previous.getTime(), incoming.getTime());
  }

  if (isExactly(previous, URL) && isExactly(incoming, URL)) {
    return previous.href === incoming.href;
  }

  if (isExactly(previous, Uint8Array) && isExactly(incoming, Uint8Array)) {
    return Equal.equals(previous, incoming);
  }

  return (isExactly(previous, Map) && isExactly(incoming, Map)) ||
    (isExactly(previous, Set) && isExactly(incoming, Set))
    ? haveSameItems(previous, incoming, depth)
    : undefined;
};

const sameData: SameContent<boolean> = (previous, incoming, depth) => {
  if (!Predicate.isObject(previous) || !Predicate.isObject(incoming)) {
    return (
      Array.isArray(previous) &&
      Array.isArray(incoming) &&
      isDenseArray(previous) &&
      isDenseArray(incoming) &&
      previous.length === incoming.length &&
      previous.every((item, index) => isSameValue(item, incoming[index], depth))
    );
  }

  if (isEffectScalar(incoming)) {
    return Equal.equals(previous, incoming);
  }

  if (Equal.isEqual(incoming) && !Redacted.isRedacted(incoming)) {
    return (
      haveSameProperties(previous, incoming, depth) &&
      Equal.equals(previous, incoming)
    );
  }

  return (
    (Object.getPrototypeOf(incoming) === Object.prototype ||
      isSchemaInstance(incoming)) &&
    haveSameProperties(previous, incoming, depth)
  );
};

const isSameValue: SameContent<boolean> = (previous, incoming, depth) =>
  Object.is(previous, incoming) ||
  (depth <= maxDepth &&
    Predicate.isObjectOrArray(previous) &&
    Predicate.isObjectOrArray(incoming) &&
    Object.getPrototypeOf(previous) === Object.getPrototypeOf(incoming) &&
    (sameBuiltIn(previous, incoming, depth + 1) ??
      sameData(previous, incoming, depth + 1)));

const plainKeys = (value: PlainObject): readonly string[] | undefined => {
  if (Object.getPrototypeOf(value) !== Object.prototype) {
    return undefined;
  }

  const keys = Object.keys(value);

  return Reflect.ownKeys(value).length === keys.length ? keys : undefined;
};

const decodedContainers: ContainerInspector = { isDenseArray, plainKeys };

export const shareDecodedData: ShareNode = (previous, incoming) => {
  let depth = 0;

  const shareChildren: ShareNode = (oldValue, newValue) => {
    if (Array.isArray(newValue)) {
      return shareArray(oldValue, newValue, decodedContainers, share);
    }

    if (
      Predicate.isObject(newValue) &&
      Object.getPrototypeOf(newValue) === Object.prototype
    ) {
      return sharePlainObject(oldValue, newValue, decodedContainers, share);
    }

    return isSameValue(oldValue, newValue, depth) ? oldValue : newValue;
  };

  const share: ShareNode = (oldValue, newValue) => {
    if (depth > maxDepth) {
      return newValue;
    }

    if (Object.is(oldValue, newValue)) {
      return oldValue;
    }

    depth += 1;
    const shared = shareChildren(oldValue, newValue);
    depth -= 1;

    return shared;
  };

  return share(previous, incoming);
};

const clientPolicies = new WeakMap<object, unknown>();

export const keepClientPolicy = <Data>(
  { client, queryKey }: QueryFunctionContext,
  data: Data
): Data => {
  if (Predicate.isObjectOrArray(data)) {
    const {
      structuralSharing = client.getDefaultOptions().queries?.structuralSharing,
    } = client.getQueryDefaults(queryKey);

    if (structuralSharing === undefined) {
      clientPolicies.delete(data);
    } else {
      clientPolicies.set(data, structuralSharing);
    }
  }

  return data;
};

const readClientPolicy = (data: unknown): unknown => {
  if (!Predicate.isObjectOrArray(data)) {
    return undefined;
  }

  const pages: readonly unknown[] =
    Predicate.isObject(data) && Array.isArray(data["pages"])
      ? data["pages"]
      : [];

  const fetched = [data, ...pages]
    .filter(Predicate.isObjectOrArray)
    .find((candidate) => clientPolicies.has(candidate));

  return fetched && clientPolicies.get(fetched);
};

const isShareNode = (policy: unknown): policy is ShareNode =>
  Predicate.isFunction(policy);

export const applySharingPolicy = (
  policy: unknown,
  previous: unknown,
  incoming: unknown,
  shareDefault: ShareNode = shareDecodedData
): unknown => {
  if (policy === false) {
    return incoming;
  }

  return isShareNode(policy)
    ? policy(previous, incoming)
    : shareDefault(previous, incoming);
};

const shareFetchedData: ShareNode = (previous, incoming) =>
  applySharingPolicy(readClientPolicy(incoming), previous, incoming);

export const withDecodedSharing = (options: RuntimeOptions): RuntimeOptions =>
  options["structuralSharing"] === undefined
    ? { ...options, structuralSharing: shareFetchedData }
    : options;
