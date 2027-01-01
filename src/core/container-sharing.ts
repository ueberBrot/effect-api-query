import * as Predicate from "effect/Predicate";

export interface PlainObject {
  readonly [key: PropertyKey]: unknown;
}

export type Container = PlainObject | readonly unknown[];

export const ownDataProperty = (
  owner: Container,
  key: PropertyKey
): { readonly value?: unknown; readonly enumerable?: boolean } | undefined => {
  const descriptor = Object.getOwnPropertyDescriptor(owner, key);

  return descriptor?.writable === undefined ? undefined : descriptor;
};

export const isEnumerableDataProperty = (owner: Container, key: PropertyKey) =>
  ownDataProperty(owner, key)?.enumerable === true;

export type ShareNode = (previous: unknown, incoming: unknown) => unknown;

interface Copy {
  readonly values: Container;
  readonly append: (key: string, value: unknown) => void;
}

const plainKeys = (value: Container): readonly string[] | undefined => {
  const keys = Reflect.ownKeys(value);

  if (
    Array.isArray(value) &&
    (Object.getPrototypeOf(value) !== Array.prototype ||
      keys.pop() !== "length" ||
      keys.length !== value.length)
  ) {
    return undefined;
  }

  return keys.every((key): key is string => typeof key === "string")
    ? keys
    : undefined;
};

export const isDenseArray = (value: Container): value is readonly unknown[] =>
  Array.isArray(value) &&
  plainKeys(value)?.every((key) => isEnumerableDataProperty(value, key)) ===
    true;

const copyPrefix = (
  source: Container,
  keys: readonly string[],
  end: number
): Copy => {
  if (!Predicate.isObject(source)) {
    const values = source.slice(0, end);

    return {
      values,
      append: (_key, value) => {
        values.push(value);
      },
    };
  }

  const values: Record<string, unknown> = {};

  const append = (key: string, value: unknown) => {
    Object.defineProperty(values, key, {
      configurable: true,
      enumerable: true,
      value,
      writable: true,
    });
  };

  if (Reflect.getPrototypeOf(source) === null) {
    Object.setPrototypeOf(values, null);
  }

  for (const key of keys.slice(0, end)) {
    append(key, source[key]);
  }

  return { values, append };
};

export const shareContainer = (
  previous: Container,
  incoming: Container,
  share: ShareNode
): Container | undefined => {
  if (Array.isArray(previous) !== Array.isArray(incoming)) {
    return undefined;
  }

  const keys = plainKeys(incoming);

  if (keys === undefined) {
    return undefined;
  }

  let sameAsPrevious: boolean = keys.length === plainKeys(previous)?.length;
  let sameAsIncoming = true;
  let copy: Copy | undefined;

  for (const [index, key] of keys.entries()) {
    const next = ownDataProperty(incoming, key);

    if (next?.enumerable !== true) {
      return undefined;
    }

    const prev = ownDataProperty(previous, key);
    const shared = share(prev?.value, next.value);

    if (copy === undefined) {
      const matchesPrevious: boolean =
        sameAsPrevious &&
        prev?.enumerable === true &&
        Object.is(shared, prev.value);

      const matchesIncoming: boolean =
        sameAsIncoming && Object.is(shared, next.value);

      if (!matchesPrevious && !matchesIncoming) {
        copy = copyPrefix(sameAsPrevious ? previous : incoming, keys, index);
      }

      sameAsPrevious = matchesPrevious;
      sameAsIncoming = matchesIncoming;
    }

    copy?.append(key, shared);
  }

  return copy?.values ?? (sameAsPrevious ? previous : incoming);
};
