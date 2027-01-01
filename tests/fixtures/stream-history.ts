import * as Schema from "effect/Schema";

import { sparseArray } from "./decoded-sharing";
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

export const Retention = Schema.Struct({
  maxChunks: StreamSize,
  extra: StreamSize,
  incoming: Schema.Int,
  seed: Schema.Literals(["dense", "sparse", "subclass"]),
});

class EventBatch extends Array<number> {
  constructor(events: readonly number[]) {
    super();
    this.push(...events);
  }
}

export const retentionSeed = ({
  maxChunks,
  extra,
  seed,
}: typeof Retention.Type) => {
  if (seed === "sparse") {
    return sparseArray();
  }

  const values = Array.from({ length: maxChunks + extra }, (_, index) => index);

  return seed === "subclass" ? new EventBatch(values) : values;
};

export const expectedRetention = (scenario: typeof Retention.Type) => {
  const { maxChunks, incoming, seed } = scenario;
  const prior = retentionSeed(scenario);
  const retained = [...prior, incoming].slice(-maxChunks);

  return {
    reads: seed === "sparse" ? [] : retained.slice(0, -1),
    values: retained,
    slots: Object.keys(retained),
    seedIntact: true,
  };
};
