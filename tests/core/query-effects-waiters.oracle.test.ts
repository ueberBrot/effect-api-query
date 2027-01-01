import { oracleProperty } from "@tanstack/oracles";

import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import {
  expectedWaiters,
  observeWaiters,
  WaitOperation,
  Finish,
} from "../fixtures/query-waiters";

const id = "query-effects-waiters";

const histories = WaitOperation.literals.flatMap((operation) =>
  Finish.literals.map((ending) => ({
    operation,
    ending,
    interrupted: [false, true],
  }))
);

oracleProperty({
  owns: [
    "src/core/query-effects.ts#queryEffects",
    "src/core/query-effects.ts#isFetching",
    "src/core/query-effects.ts#query",
    "src/core/query-effects.ts#prefetch",
    "src/core/query-effects.ts#invalidate",
    "src/core/query-effects.ts#reset",
    "src/core/query-effects.ts#refetch",
    "src/core/query-effects.ts#cancel",
    "src/core/query-effects.ts#wait",
    "src/core/query-effects.ts#wrapError",
  ],
  law: {
    statement:
      "All waiters share one fetch. Interrupting a fiber stops only that wait. Cancellation stops the selected fetch for everyone and reverts unless disabled. A surviving reader sees the shared response or the original failure. The other key keeps fetching.",
    authority:
      "ADR 0052 and QueryClient operations, Handle failures and interruption.",
    limits:
      "One active key with cached data, one sibling request, two joining readers. Reset restores an empty entry. Test success, failed reads with both refetch error policies, interruption and cancellation with or without rollback.",
  },
  histories: {
    enumerated: histories,
    states: [...WaitOperation.literals, ...Finish.literals],
  },
  label: ({ operation, ending }) => [operation, ending].join("-"),
  reached: ({ operation, ending }) => [operation, ending],
  ...effectChecks(id, expectedWaiters, observeWaiters),
  calibrations: [
    corruptObservation(id, "query-interrupt", {
      name: "aborted the request with its caller",
      checkpoint: "cancelled",
      value: true,
    }),
    corruptObservation(id, "invalidate-reject", {
      name: "ignored a throwing refetch",
      checkpoint: "first",
      value: undefined,
    }),
    corruptObservation(id, "reset-cancel", {
      name: "reverted beyond the reset",
      checkpoint: "joined",
      value: [1, "interrupted"],
    }),
    corruptObservation(id, "refetch-discard", {
      name: "cancelled the sibling",
      checkpoint: "sibling",
      value: [true, "cancelled"],
    }),
  ],
});
