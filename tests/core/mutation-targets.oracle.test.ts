import { oracleProperty } from "@tanstack/oracles";
import * as Effect from "effect/Effect";

import { configureUtils } from "#effect-api-query";

import { makeUploadLeaf } from "../fixtures/multipart-upload";
import { makeMutationApp } from "../fixtures/mutation-invalidation";
import {
  expectedTargets,
  observeTargets,
  Scope,
  Target,
} from "../fixtures/mutation-targets";
import type { Rules } from "../fixtures/mutation-targets";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";

const targeting = "mutation-target-precedence";

const histories: readonly (typeof Rules.Type)[] = [
  ...Scope.literals.flatMap((scope) =>
    Target.literals.map((target) => [{ scope, target }])
  ),
  ...Scope.literals.flatMap((scope) =>
    Scope.literals.flatMap((other) =>
      (["audit", "off", "inherit"] as const).map((target) => [
        { scope, target: "users" as const },
        { scope: other, target },
      ])
    )
  ),
  [],
  [
    { scope: "branch", target: "streams" },
    { scope: "leaf", target: "native" },
    { scope: "tree", target: "all" },
  ],
  [
    { scope: "leaf", target: "off" },
    { scope: "tree", target: "all" },
    { scope: "branch", target: "users" },
    { scope: "leaf", target: "inherit" },
  ],
];

oracleProperty({
  owns: [
    "src/core/mutation-invalidation.ts#isTarget",
    "src/core/mutation-invalidation.ts#toFilters",
    "src/core/mutation-invalidation.ts#snapshotInvalidation",
    "src/core/mutation-invalidation.ts#invalidateTargets",
    "src/core/mutation-invalidation.ts#isTargetFunction",
    "src/core/attempt.ts#mutationAttempt",
  ],
  law: {
    statement:
      "A detached mutation function has no cache to invalidate. After a successful observed mutation use the last explicit target list at the most specific scope. An empty list disables invalidation. A later unrelated option preserves targets. Snapshot the list on configuration and respect key prefixes and views.",
    authority: "ADRs 0032, 0049, 0051 and 0069 and the query defaults guide.",
    limits:
      "One RPC operation, five seeded entries and a separate prefix. Configure one scope at a time, clear the caller-owned arrays and observe inactive cache entries after success.",
  },
  histories: {
    enumerated: histories,
    states: [...Scope.literals, ...Target.literals],
  },
  label: (rules) =>
    rules.map(({ scope, target }) => [scope, target].join("-")).join("_") ||
    "empty",
  reached: (rules) => [
    ...new Set(rules.flatMap(({ scope, target }) => [scope, target])),
  ],
  ...effectChecks(targeting, expectedTargets, observeTargets),
  calibrations: [
    corruptObservation(targeting, "tree-users_leaf-off", {
      name: "kept a disabled branch",
      checkpoint: "invalidated",
      value: ["first", "second", "live", "streamed"],
    }),
    corruptObservation(targeting, "branch-one", {
      name: "invalidated the sibling",
      checkpoint: "invalidated",
      value: ["first", "second"],
    }),
    corruptObservation(targeting, "leaf-streams", {
      name: "missed the accumulated stream",
      checkpoint: "invalidated",
      value: ["live"],
    }),
  ],
});

const rejects = "mutation-target-validation";
const malformed = ["nonlist", "key", "null", "upload", "mixed"] as const;

type Malformed = (typeof malformed)[number];

const observeInvalid = Effect.fnUntraced(function* observeInvalid(
  kind: Malformed
) {
  const { rpc, invalidated } = yield* makeMutationApp();
  const leaf = yield* makeUploadLeaf;

  const values = {
    nonlist: rpc.users,
    key: [["users"]],
    null: [null],
    upload: [leaf],
    mixed: [rpc.audit, leaf],
  };

  const mutation = { invalidates: [] };
  Reflect.set(mutation, "invalidates", values[kind]);

  const outcome = yield* Effect.result(
    Effect.try(() => configureUtils(rpc.users.rename, { mutation }))
  );

  const error = outcome._tag === "Failure" ? outcome.failure.cause : undefined;

  return {
    type: error instanceof TypeError,
    message: error instanceof Error ? error.message : null,
    invalidated: invalidated(),
  };
});

oracleProperty({
  owns: [
    "src/core/mutation-invalidation.ts#isTarget",
    "src/core/mutation-invalidation.ts#toFilters",
    "src/core/mutation-invalidation.ts#snapshotInvalidation",
  ],
  law: {
    statement:
      "Reject malformed target lists and queryless multipart mutations during configuration before touching cache entries.",
    authority:
      "ADR 0069, the mutation invalidation target types and the RPC and HTTP configuration examples in the integration suite.",
    limits:
      "JavaScript callers passing a single node, a query key, null, an upload leaf or a mixed list to an RPC mutation.",
  },
  histories: { enumerated: malformed },
  label: (kind) => kind,
  ...effectChecks(
    rejects,
    (kind: Malformed) => ({
      type: true,
      message:
        kind === "nonlist"
          ? "invalidates must be an array or a function"
          : "invalidates accepts utility trees, branches, leaves, and query filters",
      invalidated: [],
    }),
    observeInvalid
  ),
  calibrations: [
    corruptObservation(rejects, "upload", {
      name: "allowed a mutation-only leaf",
      checkpoint: "type",
      value: false,
    }),
  ],
});
