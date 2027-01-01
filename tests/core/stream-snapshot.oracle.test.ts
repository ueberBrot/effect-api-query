import { oracleProperty } from "@tanstack/oracles";

import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import {
  expectedSelection,
  observeSelection,
  SnapshotSelection,
} from "../fixtures/stream-snapshot";

const selection = "snapshot-select-once";
const samples = SnapshotSelection.fields.kind.literals;
const paths = SnapshotSelection.fields.path.literals;

const selections = samples.flatMap((kind) =>
  paths.flatMap((path) =>
    [false, true].flatMap((inherited) =>
      [false, true].map((fails) => ({ kind, value: 1, path, inherited, fails }))
    )
  )
);

const selectionStates = ({
  kind,
  path,
  inherited,
  fails,
}: typeof SnapshotSelection.Type) => [
  kind,
  path,
  inherited ? "defaults" : "local",
  fails ? "throws" : "returns",
];

oracleProperty({
  owns: [
    "src/core/stream-snapshot.ts#fetchStreamSnapshot",
    "src/core/stream-snapshot.ts#readCached",
  ],
  law: {
    statement:
      "Apply the native selector once to the captured publication, completion or cache hit. Return its value or reject with its original error. The cache keeps the raw data.",
    authority:
      "The stream snapshot guide, ADR 0052 and the single-selection regression in stream-snapshot.test.ts.",
    limits:
      "One numeric RPC publication, a completed query or a successful cache entry. Include NaN, negative zero, a throwing selector and both default and local selectors.",
  },
  histories: {
    enumerated: selections,
    states: [...samples, ...paths, "defaults", "local", "throws", "returns"],
  },
  label: (history) => selectionStates(history).join("-"),
  reached: selectionStates,
  ...effectChecks(selection, expectedSelection, observeSelection),
  calibrations: [
    corruptObservation(selection, "regular-live-local-returns", {
      name: "selected the publication twice",
      checkpoint: "calls",
      value: 2,
    }),
    corruptObservation(selection, "regular-cached-defaults-throws", {
      name: "replaced the selector error",
      checkpoint: "outcome",
      value: "unexpected",
    }),
  ],
});
