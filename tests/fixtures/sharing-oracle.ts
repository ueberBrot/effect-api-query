import * as Effect from "effect/Effect";

import { cacheTwice } from "./decoded-sharing";
import { effectChecks } from "./oracle-checkpoints";

export const byPlacement = <Kind extends string>(kinds: readonly Kind[]) =>
  kinds.flatMap((kind) => [false, true].map((nested) => ({ kind, nested })));

const at = <Item>(item: Item, nested: boolean) =>
  nested ? new Set([item]) : item;

export const referenceChecks = <History extends { readonly nested: boolean }>(
  id: string,
  reuse: (history: History) => boolean,
  value: (history: History, revision: 1 | 2) => object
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
