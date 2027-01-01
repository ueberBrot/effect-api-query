import { oracleProperty } from "@tanstack/oracles";

import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import {
  Delivery,
  expectedRouting,
  observeRouting,
  Topic,
} from "../fixtures/reactivity-routing";

const routing = "reactivity-binding-keys";

const messages: readonly (readonly (typeof Topic.Type)[])[] = [
  ...Topic.literals.map((topic) => [topic]),
  ["exact", "exact", "userRecord"],
  ["groupName", "foreignRecord", "groupId"],
  ["both", "both", "missing"],
  ["exact", "foreignId", "foreignRecord", "groupRecord"],
  ["missing", "other", "foreignId"],
];

const histories = Delivery.literals.flatMap((delivery) =>
  messages.map((topics) => ({ delivery, topics }))
);

oracleProperty({
  owns: [
    "src/core/reactivity-invalidation.ts#definedKeys",
    "src/core/reactivity-invalidation.ts#bindReactivityInvalidation",
    "src/core/reactivity-invalidation.ts#runBinding",
    "src/core/reactivity-invalidation.ts#runConcurrently",
    "src/core/reactivity-invalidation.ts#enqueue",
    "src/core/reactivity-invalidation.ts#invalidateFilter",
  ],
  law: {
    statement:
      "Array keys match exact topics. A record event notifies its group and qualified IDs. Ignore undefined entries. Each matching binding runs its filters once per microtask and invalidates only the configured prefix.",
    authority:
      "ADR 0053, ADR 0051 and the Reactivity key examples in the query effects guide.",
    limits:
      "One Reactivity service, two RPC prefixes, an exact leaf binding and a record binding with two filters. Send events synchronously, in one Effect batch or across microtasks. Refetching is disabled.",
  },
  histories: {
    enumerated: histories,
    states: [...Delivery.literals, ...Topic.literals],
  },
  label: ({ delivery, topics }) => [delivery, ...topics].join("-"),
  reached: ({ delivery, topics }) => [delivery, ...new Set(topics)],
  ...effectChecks(routing, expectedRouting, observeRouting),
  calibrations: [
    corruptObservation(routing, "batch-both-both-missing", {
      name: "ran the same binding twice",
      checkpoint: "hits",
      value: { exact: 2, group: 2 },
    }),
    corruptObservation(routing, "sync-foreignRecord", {
      name: "ignored a group match",
      checkpoint: "invalidated",
      value: [false, false, false, false],
    }),
    corruptObservation(routing, "separate-exact", {
      name: "invalidated another prefix",
      checkpoint: "invalidated",
      value: [true, false, false, true],
    }),
  ],
});
