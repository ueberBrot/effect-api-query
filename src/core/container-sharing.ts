import * as Predicate from "effect/Predicate";

export interface PlainObject {
  readonly [key: PropertyKey]: unknown;
}

export type Container = PlainObject | readonly unknown[];

export const isDenseArray = (value: readonly unknown[]): boolean => {
  if (Object.getPrototypeOf(value) !== Array.prototype) {
    return false;
  }

  const keys = Object.keys(value);

  return (
    keys.length === value.length &&
    (keys.length === 0 || keys.at(-1) === String(keys.length - 1))
  );
};

const plainKeys = (value: PlainObject): readonly string[] | undefined => {
  const keys = Object.keys(value);

  return Reflect.ownKeys(value).length === keys.length ? keys : undefined;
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

export type ShareNode = (previous: unknown, incoming: unknown) => unknown;

const shareArray = (
  previous: Container,
  incoming: readonly unknown[],
  share: ShareNode
): unknown => {
  if (
    !isDenseArray(incoming) ||
    !Array.isArray(previous) ||
    !isDenseArray(previous)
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
  previous: Container,
  incoming: PlainObject,
  share: ShareNode
): unknown => {
  const keys = plainKeys(incoming);

  if (keys === undefined || !Predicate.isObject(previous)) {
    return incoming;
  }

  const oldKeys = plainKeys(previous);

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

        if (Object.getPrototypeOf(incoming) === null) {
          Object.setPrototypeOf(values, null);
        }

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

/** Shares the children of two arrays or plain objects with the same prototype. */
export const shareContainer = (
  previous: Container,
  incoming: Container,
  share: ShareNode
): unknown =>
  Predicate.isObject(incoming)
    ? sharePlainObject(previous, incoming, share)
    : shareArray(previous, incoming, share);
