import * as Schema from "effect/Schema";

import { RefetchMode, StreamSize } from "./stream-publications";

const History = Schema.Array(Schema.Int.check(Schema.isGreaterThan(0)));

export const HistoryCase = Schema.Struct({
  previous: Schema.UndefinedOr(History),
  values: History,
  maxChunks: Schema.Union([
    StreamSize,
    Schema.Literals(["unbounded", Number.MAX_SAFE_INTEGER]),
  ]),
  refetchMode: RefetchMode,
  publicationBatchSize: StreamSize,
});

export type HistoryEnding = "complete" | "failure" | "cancel" | "interrupt";

export const expectedHistory = (
  {
    previous,
    values,
    refetchMode,
    maxChunks,
    publicationBatchSize,
  }: typeof HistoryCase.Type,
  ending: HistoryEnding
) => {
  const start = refetchMode === "reset" ? undefined : previous;
  const retained = refetchMode === "append" ? (previous ?? []) : [];
  const replacing = refetchMode === "replace" && previous !== undefined;

  const after = (count: number) => {
    const history = [...retained, ...values.slice(0, count)];

    return maxChunks === "unbounded" ? history : history.slice(-maxChunks);
  };

  const publications: (readonly number[])[] = [];
  const visible = [start];

  for (const [index] of values.entries()) {
    if (!replacing && index % publicationBatchSize === 0) {
      publications.push(after(index + 1));
    }

    visible.push(publications.at(-1) ?? start);
  }

  const partial =
    values.length > 0 && (values.length - 1) % publicationBatchSize !== 0;

  const flush = ending === "complete" || ending === "failure";

  if (replacing ? ending === "complete" : partial && flush) {
    publications.push(after(values.length));
  }

  const cached =
    publications.at(-1) ?? start ?? (ending === "complete" ? [] : undefined);

  return {
    visible,
    publications,
    cached,
    outcome: ending === "complete" ? cached : ending,
  };
};
