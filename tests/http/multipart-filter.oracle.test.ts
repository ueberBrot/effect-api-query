import { oracleProperty } from "@tanstack/oracles";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";

import { createContractHydrationRegistry } from "#effect-api-query";

import { observeFilter, seedFilterEntry } from "../fixtures/filter-oracle";
import { makeUploadTree, uploads } from "../fixtures/multipart-upload";
import {
  effectChecks,
  corruptObservation,
} from "../fixtures/oracle-checkpoints";
import { makeQueryClient } from "../fixtures/query-cache";
import { View, namespace } from "../fixtures/query-prefix";

const id = "multipart-views";
const scopes = ["root", "group"] as const;

const histories = scopes.flatMap((scope) =>
  View.literals.map((view) => ({ scope, view }))
);

type History = (typeof histories)[number];

const inspect = Effect.fnUntraced(function* inspect({ scope, view }: History) {
  const tree = yield* makeUploadTree;
  const client = yield* makeQueryClient();
  const { files } = tree;
  const node = scope === "root" ? tree : files;
  const forged = [...files.upload.key(), view];
  const seed = seedFilterEntry(client);
  seed(forged, "upload");
  seed(files.list.queryKey(), "query");
  seed(files.list.infiniteKey(), "infinite");
  seed(files.list.metadataKey(), "metadata");

  const { branch, matches, veto } = observeFilter(
    client,
    (opts) => node.queryFilter({ ...opts, view }),
    false
  );

  return {
    branch,
    matches,
    veto,
    broad: client.getQueriesData(node.queryFilter()).length,
    registered: createContractHydrationRegistry(uploads).matches(forged),
    mutation: files.upload.mutationKey(),
    methods: Arr.sort(
      Object.entries(files.upload).flatMap(([name, method]) =>
        Predicate.isFunction(method) ? [name] : []
      ),
      Order.String
    ),
  };
});

oracleProperty({
  owns: [
    "src/core/utility-tree.ts#operationViews",
    "src/core/utility-tree.ts#createBufferedBuilders",
    "src/core/utility-tree.ts#mutationKey",
    "src/core/branch-filter.ts#matcherFor",
    "src/core/branch-filter.ts#createBranchFilter",
  ],
  law: {
    statement:
      "A multipart mutation has direct execution and mutation methods but no query view. A root or group view filter excludes fabricated upload entries before invoking the user predicate, keeps the corresponding buffered sibling view, and respects a veto. The unqualified prefix still selects all descendants.",
    authority:
      "ADRs 0023, 0024, 0050 and 0051. The contract hydration registry follows query capabilities.",
    limits:
      "A buffered HTTP upload next to a list operation in the same group. Query, metadata, infinite, streamed and live keys seeded directly in QueryClient. No network traffic.",
  },
  histories: { enumerated: histories, states: [...scopes, ...View.literals] },
  label: ({ scope, view }) => [scope, view].join("-"),
  reached: ({ scope, view }) => [scope, view],
  ...effectChecks(
    id,
    ({ scope, view }: History) => {
      const root = [namespace, "http", "uploads"];
      const group = [...root, "files"];
      const matches = view === "live" || view === "streamed" ? [] : [view];

      return {
        branch: scope === "root" ? root : group,
        matches,
        veto: [matches.length, 0],
        broad: 4,
        registered: false,
        mutation: [...group, "upload", null, "mutation"],
        methods: ["call", "effect", "key", "mutationKey", "mutationOptions"],
      };
    },
    inspect
  ),
  calibrations: [
    corruptObservation(id, "root-query", {
      name: "made upload queryable",
      checkpoint: "matches",
      value: ["upload", "query"],
    }),
    corruptObservation(id, "group-live", {
      name: "registered a multipart snapshot",
      checkpoint: "registered",
      value: true,
    }),
  ],
});
