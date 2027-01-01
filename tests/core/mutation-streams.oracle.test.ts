import { oracleProperty } from "@tanstack/oracles";

import {
  expectedStream,
  observeStream,
  selections,
  subscriptions,
  views,
} from "../fixtures/mutation-streams";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";

const reconnect = "mutation-stream-refetch";

oracleProperty({
  owns: [
    "src/core/mutation-invalidation.ts#invalidateTargets",
    "src/core/attempt.ts#mutationAttempt",
  ],
  law: {
    statement:
      "An observed mutation finishes while a selected stream is open. By default only active matching views reconnect. Native refetch filters can select other subscriptions or just mark them stale. A new publication makes the query fresh, and cancellation releases each connection.",
    authority:
      "ADRs 0037 and 0069, the stream guide and QueryClient.invalidateQueries.",
    limits:
      "A single RPC stream that never finishes, one successful mutation, all four publication policies and an explicit final cancellation.",
  },
  histories: {
    enumerated: views.flatMap((view) =>
      subscriptions.flatMap((subscription) =>
        selections.map((selection) => ({ view, subscription, selection }))
      )
    ),
    states: [
      ...views.map((view) => `view-${view}`),
      ...subscriptions,
      ...selections,
    ],
  },
  label: ({ view, subscription, selection }) =>
    [view, subscription, selection].join("-"),
  reached: ({ view, subscription, selection }) => [
    `view-${view}`,
    subscription,
    selection,
  ],
  ...effectChecks(reconnect, expectedStream, observeStream),
  calibrations: [
    corruptObservation(reconnect, "live-observer-branch", {
      name: "left the first subscription connected",
      checkpoint: "working",
      value: { opened: 1, closed: 0 },
    }),
    corruptObservation(reconnect, "append-observer-all", {
      name: "discarded the original stream history",
      checkpoint: "visible",
      value: [{ id: 2, name: "Ada" }],
    }),
    corruptObservation(reconnect, "replace-inactive-all", {
      name: "marked an unpublished replacement fresh",
      checkpoint: "stale",
      value: false,
    }),
  ],
});
