import * as Effect from "effect/Effect";

import { cacheTwice, unreadable } from "./decoded-sharing";
import { effectChecks } from "./oracle-checkpoints";

const byPlacement = <Kind extends string>(kinds: readonly Kind[]) =>
  kinds.flatMap((kind) => [false, true].map((nested) => ({ kind, nested })));

const at = <Item>(item: Item, nested: boolean) =>
  nested ? new Set([item]) : item;

export const referenceChecks = <History extends { readonly nested: boolean }>(
  id: string,
  reuse: (history: History) => boolean,
  value: (history: History, revision: 1 | 2) => object | null
) =>
  effectChecks(
    id,
    (history: History) => {
      const reference = reuse(history);

      return { reference, incoming: !reference };
    },
    (history: History) =>
      Effect.sync(() => {
        const previous = at(value(history, 1), history.nested);
        const incoming = at(value(history, 2), history.nested);
        const { data } = cacheTwice(previous, incoming);

        return { reference: data === previous, incoming: data === incoming };
      })
  );

export const placedChecks = <Kind extends string>(
  id: string,
  kinds: readonly Kind[],
  equivalent: readonly NoInfer<Kind>[],
  samples: Record<Kind, (n: 1 | 2) => object>
) => {
  const histories = byPlacement(kinds);

  type History = (typeof histories)[number];

  return {
    histories: { enumerated: histories, states: kinds },
    label: ({ kind, nested }: History) => (nested ? `set-${kind}` : kind),
    reached: ({ kind }: History) => [kind],
    ...referenceChecks<History>(
      id,
      ({ kind }) => equivalent.includes(kind),
      ({ kind }, n) => samples[kind](n)
    ),
  };
};

export const withPrototype = <Value extends object>(
  value: Value,
  prototype: ReturnType<typeof Reflect.getPrototypeOf>
) => {
  Object.setPrototypeOf(value, prototype);

  return value;
};

export const asSubclass = <Value extends object>(value: Value) =>
  withPrototype(value, withPrototype({}, Reflect.getPrototypeOf(value)));

const states = [
  "same",
  "changed",
  "own",
  "hidden",
  "symbol",
  "added",
  "removed",
  "getter",
  "previous-getter",
  "subclass",
] as const;

interface FieldHistory<Kind extends string> {
  readonly kind: Kind;
  readonly state: (typeof states)[number];
  readonly nested: boolean;
}

const revision = Symbol("revision");

const withState = <Value extends object>(
  item: Value,
  state: FieldHistory<string>["state"],
  access: string,
  n: 1 | 2
) => {
  switch (state) {
    case "same":
    case "changed": {
      return item;
    }

    case "own": {
      return Object.assign(item, { revision: n });
    }

    case "hidden": {
      return Object.defineProperty(item, "revision", { value: n });
    }

    case "symbol": {
      return Object.assign(item, { [revision]: n });
    }

    case "added":
    case "removed": {
      return (state === "added") === (n === 2)
        ? Object.assign(item, { revision: n })
        : item;
    }

    case "subclass": {
      return n === 1 ? item : asSubclass(item);
    }

    case "previous-getter":
    case "getter": {
      return (state === "getter") === (n === 1)
        ? item
        : Object.defineProperty(item, access, unreadable);
    }

    default: {
      throw new Error("Unexpected state");
    }
  }
};

export const fieldChecks = <Kind extends string>(
  id: string,
  types: readonly Kind[],
  native: Record<Kind, (n: number) => object>,
  access: Record<Kind, string>
) => {
  const histories = byPlacement(types).flatMap((entry) =>
    states.map((state) => ({ ...entry, state }))
  );

  type History = FieldHistory<Kind>;

  const reached = ({ kind, state, nested }: History) => [
    kind,
    state,
    nested ? "nested" : "root",
  ];

  return {
    histories: {
      enumerated: histories,
      states: [...types, ...states, "nested", "root"],
    },
    label: (history: History) => reached(history).join("-"),
    reached,
    ...referenceChecks(
      id,
      ({ state }: History) => state === "same",
      ({ kind, state }, n) =>
        withState(
          native[kind](state === "changed" ? n : 1),
          state,
          access[kind],
          n
        )
    ),
  };
};
