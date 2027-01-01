import { differs, oracleProperty, pass } from "@tanstack/oracles";
import type { Observation } from "@tanstack/oracles";
import * as Effect from "effect/Effect";

import { observeHistory } from "../fixtures/observe-history";
import { expectedHistory } from "../fixtures/stream-history";
import type { HistoryCase } from "../fixtures/stream-history";
import { RefetchMode } from "../fixtures/stream-publications";

const id = "accumulated-publication";
const endings = ["complete", "failure", "cancel", "interrupt"] as const;
const seeds = [[9], undefined, [], [7, 8, 9]] as const;

const batches = [
  { values: [1, 2], publicationBatchSize: 3, maxChunks: 3 },
  { values: [], publicationBatchSize: 3, maxChunks: 1 },
  { values: [1], publicationBatchSize: 3, maxChunks: 2 },
  { values: [1, 2, 3, 4], publicationBatchSize: 3, maxChunks: 2 },
  { values: [1, 2, 3, 4, 5, 6], publicationBatchSize: 2, maxChunks: 3 },
  { values: [1, 1, 2], publicationBatchSize: 1, maxChunks: 1 },
  { values: [1, 2, 3, 4, 5], publicationBatchSize: 3, maxChunks: "unbounded" },
] as const;

const boundary = ({
  previous,
  refetchMode,
  values,
  publicationBatchSize,
}: typeof HistoryCase.Type) => {
  if (values.length === 0) {
    return "empty stream";
  }

  if (refetchMode === "replace" && previous !== undefined) {
    return "deferred replacement";
  }

  if (values.length === 1) {
    return "first publication";
  }

  return (values.length - 1) % publicationBatchSize === 0
    ? "full batch"
    : "partial batch";
};

const enumerated = batches.flatMap((batch) =>
  seeds.flatMap((previous) =>
    RefetchMode.literals.flatMap((refetchMode) => {
      const history = { ...batch, previous, refetchMode };
      const last = boundary(history);
      const finishes = endings.map((ending) => ({ ...history, ending }));

      return last === "first publication" || last === "full batch"
        ? [...finishes, { ...history, ending: "cancelOnWrite" as const }]
        : finishes;
    })
  )
);

const corruptions = [
  {
    name: "expose a replacement before success",
    refetchMode: "replace",
    ending: "complete",
    checkpoint: "visible",
    value: [[9], [1], [1, 2]],
  },
  {
    name: "flush the pending value on cancellation",
    refetchMode: "append",
    ending: "cancel",
    checkpoint: "cached",
    value: [9, 1, 2],
  },
  {
    name: "drop the final partial batch on failure",
    refetchMode: "reset",
    ending: "failure",
    checkpoint: "publications",
    value: [[1]],
  },
  {
    name: "return the prior history after a replacement",
    refetchMode: "replace",
    ending: "complete",
    checkpoint: "outcome",
    value: [9],
  },
] as const;

oracleProperty({
  id,
  owns: [
    "src/core/streamed-query.ts#makeStreamQuery",
    "src/core/stream-publication.ts#publishStream",
  ],
  law: {
    statement:
      "For every accumulated refetch, reset starts empty, append keeps the prior history, and replace publishes only on success. For initial fetches, reset and append, publish the first event immediately and then each full batch. Flush the remainder on completion or failure and drop it on cancellation. Retain only the newest maxChunks on every publication.",
    authority:
      "ADR 0037, Choose Stream History (Batch accumulated publications) and the Interrupted state in spec/stream_publication.spock.",
    limits:
      "Count-based RPC streams, cold or seeded via setQueryData, without initialData, retries or concurrent writes. Interrupt the source or cancel the query on a pull or publication with revert false.",
  },
  histories: {
    enumerated,
    states: [
      ...RefetchMode.literals,
      ...endings,
      "cancelOnWrite",
      "initial",
      "empty seed",
      "seeded",
      "empty stream",
      "first publication",
      "deferred replacement",
      "full batch",
      "partial batch",
      "unbounded",
      "trimmed",
    ],
  },
  label: (history) => JSON.stringify(history),
  reached: (history) => {
    const { previous, refetchMode, ending, values, maxChunks } = history;
    const states: string[] = [refetchMode, ending, boundary(history)];

    if (previous === undefined) {
      states.push("initial");
    } else {
      states.push(previous.length === 0 ? "empty seed" : "seeded");
    }

    if (maxChunks === "unbounded") {
      states.push("unbounded");
    } else if (ending === "complete" && values.length > maxChunks) {
      states.push("trimmed");
    }

    return states;
  },
  model: ({ ending, ...history }) =>
    expectedHistory(history, ending === "cancelOnWrite" ? "cancel" : ending),
  driver: async ({ ending, ...history }, observe) => {
    try {
      const actual = await Effect.runPromise(
        observeHistory(history, ending).pipe(
          Effect.scoped,
          Effect.timeout("2 seconds")
        )
      );

      observe("visible", actual.visible);
      observe("publications", actual.publications);
      observe("cached", actual.cached);
      observe(
        "outcome",
        actual.outcome instanceof Error
          ? String(actual.outcome)
          : actual.outcome
      );
    } catch (error) {
      observe("error", String(error));
    }
  },
  check: (_, trace, expected) =>
    differs("history", id, trace, [
      { checkpoint: "visible", value: expected.visible },
      { checkpoint: "publications", value: expected.publications },
      { checkpoint: "cached", value: expected.cached },
      { checkpoint: "outcome", value: expected.outcome },
    ]) ?? pass,
  calibrations: corruptions.map(
    ({ name, refetchMode, ending, checkpoint, value }) => ({
      name,
      law: id,
      history: {
        enumerated: JSON.stringify({
          ...batches[0],
          previous: seeds[0],
          refetchMode,
          ending,
        }),
      },
      corrupt: (trace: readonly Observation[]) =>
        trace.map((step) =>
          step.checkpoint === checkpoint ? { ...step, value } : step
        ),
    })
  ),
});
