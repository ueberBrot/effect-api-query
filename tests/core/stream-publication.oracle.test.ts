import { oracleProperty } from "@tanstack/oracles";

import { observeHistory, observeRetention } from "../fixtures/observe-history";
import {
  effectChecks,
  corruptObservation,
} from "../fixtures/oracle-checkpoints";
import {
  expectedHistory,
  expectedRetention,
  Retention,
} from "../fixtures/stream-history";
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
  owns: [
    "src/core/streamed-query.ts#makeStreamQuery",
    "src/core/streamed-query.ts#prepareStream",
    "src/core/streamed-query.ts#prepareAccumulatedPolicy",
    "src/core/streamed-query.ts#appendHistory",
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
  ...effectChecks(
    id,
    ({ ending, ...history }: (typeof enumerated)[number]) =>
      expectedHistory(history, ending === "cancelOnWrite" ? "cancel" : ending),
    ({ ending, ...history }) => observeHistory(history, ending)
  ),
  calibrations: corruptions.map(({ refetchMode, ending, ...corruption }) =>
    corruptObservation(
      id,
      JSON.stringify({
        ...batches[0],
        previous: seeds[0],
        refetchMode,
        ending,
      }),
      corruption
    )
  ),
});

const retention = "bounded-history-copy";

const kinds = Retention.fields.seed.literals;

const copies = [1, 2, 3, 4].flatMap((maxChunks) =>
  kinds.map((seed) => ({ maxChunks, extra: 2, incoming: 8, seed }))
);

oracleProperty({
  owns: ["src/core/streamed-query.ts#appendHistory"],
  law: {
    statement:
      "Append only copies prior elements that fit next to the new value. Retained holes become own undefined elements. The seed stays intact and its constructor is not called.",
    authority:
      "ADRs 0032 and 0037, the sparse seed regression in tests/rpc/create-utils-streaming.test.ts and tests/core/stream-history.test.ts.",
    limits:
      "One new value, structural sharing off, a sparse two-slot seed or an oversized plain or subclassed array with tracked indexed reads.",
  },
  histories: {
    enumerated: copies,
    states: [...kinds, "keep", "discard"],
  },
  label: ({ maxChunks, seed }) => `${maxChunks}-${seed}`,
  reached: ({ maxChunks, seed }) => [
    seed,
    maxChunks === 1 ? "discard" : "keep",
  ],
  ...effectChecks(retention, expectedRetention, observeRetention),
  calibrations: [
    corruptObservation(retention, "3-sparse", {
      name: "a retained hole stayed absent",
      checkpoint: "slots",
      value: ["1", "2"],
    }),
  ],
});
