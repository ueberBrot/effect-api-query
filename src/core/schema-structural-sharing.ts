import type * as Equivalence from "effect/Equivalence";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import { shareArray, sharePlainObject } from "./container-sharing";
import type {
  ContainerInspector,
  PlainObject,
  ShareNode,
} from "./container-sharing";

/** An atomic decoded-value policy; include all meaningful instance state. */
export interface SchemaStructuralSharingOptions<T> {
  readonly equivalence: Equivalence.Equivalence<T>;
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

const makeStrictInspector = (): ContainerInspector => {
  const arrays = new Map<readonly unknown[], boolean>();
  const objects = new Map<PlainObject, readonly string[] | undefined>();

  const isDenseArray = (value: readonly unknown[]): boolean => {
    const cached = arrays.get(value);

    if (cached !== undefined) {
      return cached;
    }

    const dense = isPlainDenseArray(value);
    arrays.set(value, dense);

    return dense;
  };

  const plainKeys = (value: PlainObject): readonly string[] | undefined => {
    if (Object.getPrototypeOf(value) !== Object.prototype) {
      return undefined;
    }

    const cached = objects.get(value);

    if (cached !== undefined || objects.has(value)) {
      return cached;
    }

    const keys = plainObjectKeys(value);
    objects.set(value, keys);

    return keys;
  };

  return { isDenseArray, plainKeys };
};

const isPlainContainer = (value: PlainObject | unknown[]): boolean =>
  Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype;

const canInspectAtom = (
  value: unknown,
  containers: ContainerInspector,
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
    ? containers.isDenseArray(value) &&
      value.every((item) => canInspectAtom(item, containers, checked))
    : (containers
        .plainKeys(value)
        ?.every((key) => canInspectAtom(value[key], containers, checked)) ??
      false);

  checked.set(value, safe);

  return safe;
};

const screenChildren = (
  value: PlainObject | unknown[],
  ancestors: Set<object>,
  containers: ContainerInspector,
  checked: Map<object, boolean>
): boolean => {
  let safe = true;

  if (Array.isArray(value)) {
    if (!containers.isDenseArray(value)) {
      return false;
    }

    // oxlint-disable-next-line typescript/prefer-for-of
    for (let index = 0; index < value.length; index += 1) {
      if (!screenIncoming(value[index], ancestors, containers, checked)) {
        safe = false;
      }
    }

    return safe;
  }

  const keys = containers.plainKeys(value);

  if (keys === undefined) {
    return false;
  }

  for (const key of keys) {
    if (!screenIncoming(value[key], ancestors, containers, checked)) {
      safe = false;
    }
  }

  return safe;
};

const screenIncoming = (
  value: unknown,
  ancestors: Set<object>,
  containers: ContainerInspector,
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
  const safe = screenChildren(value, ancestors, containers, checked);
  ancestors.delete(value);
  checked.set(value, safe);

  return safe;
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
    const containers = makeStrictInspector();
    const checked = new Map<object, boolean>();
    screenIncoming(incoming, new Set(), containers, checked);

    const share: ShareNode = (oldValue, newValue) => {
      if (Object.is(oldValue, newValue)) {
        return oldValue;
      }

      if (canInspectAtom(newValue, containers, checked)) {
        const canInspectPrevious = canInspectAtom(
          oldValue,
          containers,
          checked
        );

        if (accepts(newValue)) {
          return canInspectPrevious &&
            accepts(oldValue) &&
            options.equivalence(oldValue, newValue)
            ? oldValue
            : newValue;
        }
      }

      if (Array.isArray(newValue)) {
        return shareArray(oldValue, newValue, containers, share);
      }

      if (Predicate.isObject(newValue)) {
        return sharePlainObject(oldValue, newValue, containers, share);
      }

      return newValue;
    };

    return share(previous, incoming);
  };
};
