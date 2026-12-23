import type * as Equivalence from "effect/Equivalence";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

/** An atomic decoded-value policy; include all meaningful instance state. */
export interface SchemaStructuralSharingOptions<T> {
  readonly equivalence: Equivalence.Equivalence<T>;
}

interface PlainObject {
  readonly [key: PropertyKey]: unknown;
}

interface ContainerCache {
  readonly arrays: Map<readonly unknown[], boolean>;
  readonly objects: Map<PlainObject, readonly string[] | undefined>;
}

const isPlainDenseArray = (value: readonly unknown[]): boolean => {
  if (Object.getPrototypeOf(value) !== Array.prototype) {
    return false;
  }

  const { length } = value;

  if (Reflect.ownKeys(value).length !== length + 1) {
    return false;
  }

  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, index);

    if (
      descriptor?.enumerable !== true ||
      !Object.hasOwn(descriptor, "value")
    ) {
      return false;
    }
  }

  return true;
};

const plainObjectKeys = (value: PlainObject): readonly string[] | undefined => {
  const keys: string[] = [];

  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (
      !Predicate.isString(key) ||
      descriptor?.enumerable !== true ||
      !Object.hasOwn(descriptor, "value")
    ) {
      return undefined;
    }

    keys.push(key);
  }

  return keys;
};

const inspectArray = (
  value: readonly unknown[],
  cache: ContainerCache
): boolean => {
  const cached = cache.arrays.get(value);

  if (cached !== undefined) {
    return cached;
  }

  const plain = isPlainDenseArray(value);
  cache.arrays.set(value, plain);

  return plain;
};

const inspectPlainObject = (
  value: PlainObject,
  cache: ContainerCache
): readonly string[] | undefined => {
  if (Object.getPrototypeOf(value) !== Object.prototype) {
    return undefined;
  }

  const cached = cache.objects.get(value);

  if (cached !== undefined || cache.objects.has(value)) {
    return cached;
  }

  const keys = plainObjectKeys(value);
  cache.objects.set(value, keys);

  return keys;
};

const isPlainContainer = (value: PlainObject | unknown[]): boolean =>
  Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype;

const canInspectAtom = (
  value: unknown,
  cache: ContainerCache,
  checked: Map<object, boolean>
): boolean => {
  if (!Predicate.isObjectOrArray(value)) {
    return true;
  }

  if (!isPlainContainer(value)) {
    return Object.getPrototypeOf(value) !== null;
  }

  const previous = checked.get(value);

  if (previous !== undefined) {
    return previous;
  }

  checked.set(value, false);

  const safe = Array.isArray(value)
    ? inspectArray(value, cache) &&
      value.every((item) => canInspectAtom(item, cache, checked))
    : (inspectPlainObject(value, cache)?.every((key) =>
        canInspectAtom(value[key], cache, checked)
      ) ?? false);

  checked.set(value, safe);

  return safe;
};

const setOwnDataProperty = (
  target: Record<string, unknown>,
  key: string,
  value: unknown
): void => {
  if (key in target) {
    Object.defineProperty(target, key, {
      configurable: true,
      enumerable: true,
      value,
      writable: true,
    });
  } else {
    target[key] = value;
  }
};

const screenChildren = (
  value: PlainObject | unknown[],
  ancestors: Set<object>,
  cache: ContainerCache,
  checked: Map<object, boolean>
): boolean => {
  let safe = true;

  if (Array.isArray(value)) {
    if (!inspectArray(value, cache)) {
      return false;
    }

    // oxlint-disable-next-line typescript/prefer-for-of
    for (let index = 0; index < value.length; index += 1) {
      if (!screenIncoming(value[index], ancestors, cache, checked)) {
        safe = false;
      }
    }

    return safe;
  }

  const keys = inspectPlainObject(value, cache);

  if (keys === undefined) {
    return false;
  }

  for (const key of keys) {
    if (!screenIncoming(value[key], ancestors, cache, checked)) {
      safe = false;
    }
  }

  return safe;
};

const screenIncoming = (
  value: unknown,
  ancestors: Set<object>,
  cache: ContainerCache,
  checked: Map<object, boolean>
): boolean => {
  if (!Predicate.isObjectOrArray(value)) {
    return true;
  }

  if (!isPlainContainer(value)) {
    return Object.getPrototypeOf(value) !== null;
  }

  if (ancestors.has(value)) {
    throw new TypeError("Schema sharing requires acyclic plain containers");
  }

  const existing = checked.get(value);

  if (existing !== undefined) {
    return existing;
  }

  ancestors.add(value);
  const safe = screenChildren(value, ancestors, cache, checked);
  ancestors.delete(value);
  checked.set(value, safe);

  return safe;
};

type ShareNode = (previous: unknown, incoming: unknown) => unknown;

const shareArray = (
  previous: unknown,
  incoming: readonly unknown[],
  cache: ContainerCache,
  share: ShareNode
): unknown => {
  if (
    !inspectArray(incoming, cache) ||
    !Array.isArray(previous) ||
    !inspectArray(previous, cache)
  ) {
    return incoming;
  }

  const previousArray: readonly unknown[] = previous;
  const { length } = incoming;
  let sameAsPrevious: boolean = previousArray.length === length;
  let sameAsIncoming = true;
  let values: unknown[] | undefined;

  for (let index = 0; index < length; index += 1) {
    const next: unknown = incoming[index];
    const prev: unknown = previousArray[index];
    const shared = share(prev, next);

    if (values === undefined) {
      const matchesPrevious: boolean =
        sameAsPrevious && Object.is(shared, prev);

      const matchesIncoming: boolean =
        sameAsIncoming && Object.is(shared, next);

      if (!matchesPrevious && !matchesIncoming) {
        values = (sameAsPrevious ? previousArray : incoming).slice(0, index);
        values.push(shared);
      }

      sameAsPrevious = matchesPrevious;
      sameAsIncoming = matchesIncoming;
    } else {
      values.push(shared);
    }
  }

  return values ?? (sameAsPrevious ? previousArray : incoming);
};

const sharePlainObject = (
  previous: unknown,
  incoming: PlainObject,
  cache: ContainerCache,
  share: ShareNode
): unknown => {
  const keys = inspectPlainObject(incoming, cache);

  if (keys === undefined || !Predicate.isObject(previous)) {
    return incoming;
  }

  const oldKeys = inspectPlainObject(previous, cache);

  if (oldKeys === undefined) {
    return incoming;
  }

  let sameAsPrevious: boolean = keys.length === oldKeys.length;
  let sameAsIncoming = true;
  let values: Record<string, unknown> | undefined;

  for (let index = 0; index < keys.length; index += 1) {
    const key = keys[index];

    if (key === undefined) {
      continue;
    }

    const hasPrevious = Object.hasOwn(previous, key);
    const prev = hasPrevious ? previous[key] : undefined;
    const next = incoming[key];
    const shared = share(prev, next);

    if (values === undefined) {
      const matchesPrevious: boolean =
        sameAsPrevious && hasPrevious && Object.is(shared, prev);

      const matchesIncoming: boolean =
        sameAsIncoming && Object.is(shared, next);

      if (!matchesPrevious && !matchesIncoming) {
        values = {};
        const source = sameAsPrevious ? previous : incoming;

        for (const priorKey of keys.slice(0, index)) {
          setOwnDataProperty(values, priorKey, source[priorKey]);
        }

        setOwnDataProperty(values, key, shared);
      }

      sameAsPrevious = matchesPrevious;
      sameAsIncoming = matchesIncoming;
    } else {
      setOwnDataProperty(values, key, shared);
    }
  }

  return values ?? (sameAsPrevious ? previous : incoming);
};

/**
 * Opt-in positional sharing of immutable decoded atoms inside plain containers.
 * The schema validates atoms, never encodes or decodes them. Its type-side
 * checks and equivalence must be synchronous and service-free. Invalid atoms
 * and unsupported objects pass through; callback defects propagate.
 */
export const schemaStructuralSharing = <T>(
  schema: Schema.Schema<T>,
  options: SchemaStructuralSharingOptions<NoInfer<T>>
): ((previous: unknown, incoming: unknown) => unknown) => {
  const accepts = Schema.is(schema);

  return (previous, incoming) => {
    const cache: ContainerCache = {
      arrays: new Map(),
      objects: new Map(),
    };

    const checked = new Map<object, boolean>();
    screenIncoming(incoming, new Set(), cache, checked);

    const share: ShareNode = (oldValue, newValue) => {
      if (Object.is(oldValue, newValue)) {
        return oldValue;
      }

      if (canInspectAtom(newValue, cache, checked)) {
        const canInspectPrevious = canInspectAtom(oldValue, cache, checked);

        if (accepts(newValue)) {
          return canInspectPrevious &&
            accepts(oldValue) &&
            options.equivalence(oldValue, newValue)
            ? oldValue
            : newValue;
        }
      }

      if (Array.isArray(newValue)) {
        return shareArray(oldValue, newValue, cache, share);
      }

      if (Predicate.isObject(newValue)) {
        return sharePlainObject(oldValue, newValue, cache, share);
      }

      return newValue;
    };

    return share(previous, incoming);
  };
};
