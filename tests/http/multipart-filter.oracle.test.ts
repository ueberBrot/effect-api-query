import { oracleProperty } from "@tanstack/oracles";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";

import {
  createHttpApiQueryUtils,
  EffectHttpApiQueryConfigError,
  createContractHydrationRegistry,
} from "#effect-api-query";

import { captureThrown } from "../fixtures/async";
import { observeFilter, seedFilterEntry } from "../fixtures/filter-oracle";
import { makeUnusedHttpClient } from "../fixtures/http-client";
import {
  makeUploadTree,
  uploads,
  encoderApi,
} from "../fixtures/multipart-upload";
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
    "src/core/utility-tree.ts#buildBranch",
    "src/core/utility-tree.ts#insertLeaf",
    "src/core/utility-tree.ts#build",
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

const registration = "http-declared-encoders";

const registrations = [
  "ignored",
  "unavailable",
  "missing",
  "upload",
  "ping",
  "unknown",
  "group",
  "flattened",
  "malformed",
] as const;

const attempts = registrations.map((target) => ({ target }));

type Attempt = (typeof attempts)[number];

const registrationNames = {
  unavailable: "files",
  missing: "save.one",
  upload: "upload",
  ping: "ping",
  unknown: "unknown",
  group: "other",
  flattened: "forms.v1.save.one",
};

const inspectRegistration = Effect.fnUntraced(function* inspectRegistration({
  target,
}: Attempt) {
  const client = yield* makeUnusedHttpClient(encoderApi);
  let calls = 0;

  const encode = () => {
    calls += 1;

    return null;
  };

  const endpoints = { "save.one": encode };
  const keyEncoders = { "forms.v1": endpoints };

  if (target === "ignored") {
    Reflect.set(keyEncoders, "other", undefined);
    Reflect.set(endpoints, "unknown", undefined);
  } else if (target === "missing") {
    Reflect.deleteProperty(endpoints, "save.one");
  } else if (target === "group" || target === "unavailable") {
    Reflect.set(keyEncoders, target === "group" ? "other" : "files", {});
  } else if (target === "flattened") {
    Reflect.set(keyEncoders, "forms.v1.save.one", encode);
  } else if (target === "malformed") {
    Reflect.set(keyEncoders, "forms.v1", encode);
  } else {
    Reflect.set(endpoints, target, encode);
  }

  const build = () =>
    createHttpApiQueryUtils(encoderApi, { client, keyEncoders });

  if (target === "ignored") {
    const tree = build();
    const before = calls;
    const key = tree["save.one"].queryKey({ input: { payload: 1 } });

    return { before, calls, key: key.at(-1) };
  }

  if (target === "malformed") {
    return { code: captureThrown(TypeError, build).message, calls };
  }

  const error = captureThrown(EffectHttpApiQueryConfigError, build);

  return {
    code: error.code,
    api: error.apiId,
    group: error.groupId ?? null,
    endpoint: error.endpoint ?? null,
    method: error.method ?? null,
    named: error.message.includes(registrationNames[target]),
    calls,
  };
});

oracleProperty({
  owns: [
    "src/core/utility-tree.ts#normalizeKeyEncoders",
    "src/http/operation.ts#flattenKeyEncoders",
  ],
  law: {
    statement:
      "Ignore undefined encoders and reject invalid HTTP maps before running an encoder. Name the offending registration. Report the declared API, group, endpoint and method only for operations that actually exist, even when the group is projected at the root and names contain dots.",
    authority:
      "ADRs 0022, 0023 and 0046 plus the custom key encoder guide on declaration-based maps.",
    limits:
      "Nested or flattened declarations, unknown or unencodable groups, unknown endpoint, inputless GET and mutation-only POST next to a required encoder.",
  },
  histories: { enumerated: attempts, states: registrations },
  label: ({ target }) => target,
  reached: ({ target }) => [target],
  ...effectChecks(
    registration,
    ({ target }: Attempt) => {
      if (target === "malformed") {
        return {
          code: "HTTP key encoders must be grouped by endpoint",
          calls: 0,
        };
      }

      if (target === "ignored") {
        return { before: 0, calls: 1, key: null };
      }

      if (target === "missing") {
        return {
          code: "MissingKeyEncoder",
          api: "maps",
          group: "forms.v1",
          endpoint: "save.one",
          method: "POST",
          named: true,
          calls: 0,
        };
      }

      const declared = target === "upload" || target === "ping";

      return {
        code: "UnknownKeyEncoder",
        api: "maps",
        group: declared ? "forms.v1" : null,
        endpoint: declared ? target : null,
        method: declared ? { ping: "GET", upload: "POST" }[target] : null,
        named: true,
        calls: 0,
      };
    },
    inspectRegistration
  ),
  calibrations: [
    corruptObservation(registration, "upload", {
      name: "lost the endpoint identity",
      checkpoint: "endpoint",
      value: null,
    }),
  ],
});
