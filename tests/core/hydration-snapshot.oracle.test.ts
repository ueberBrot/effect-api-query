import { oracleProperty } from "@tanstack/oracles";
import * as Effect from "effect/Effect";

import { createRpcQueryUtils, HydrationCodecError } from "#effect-api-query";
import {
  createHydrationRegistry,
  queryViewCodec,
} from "#effect-api-query/advanced";

import { makeUnusedRpcClient } from "../fixtures/effect-rpc";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import {
  customProfileCodec,
  reorderedScope,
  expectedTransfer,
  profileGroup,
  makeProfileRegistry,
  profileTree,
  observeTransfer,
  SnapshotState,
  Transfer,
} from "../fixtures/profile-snapshot";
import { Profile } from "../types/docs-hydration-rich";

const id = "profile-snapshot";
const faults = Transfer.fields.fault.literals;
const states = SnapshotState.literals;

const enumerated = faults.flatMap((fault) =>
  [[], ...states.map((state) => [state]), states].map((entries) => ({
    entries,
    fault,
  }))
);

oracleProperty({
  owns: [
    "src/core/hydration-snapshot.ts#dehydrateQueries",
    "src/core/hydration-snapshot.ts#hydrateQueries",
    "src/core/hydration.ts#buildHydrationRegistry",
  ],
  law: {
    statement:
      "Only registered, settled successes cross the JSON boundary. Mutations stay behind. Bypass client serializers, preserve profile classes and rich fields, and decode the whole batch before publishing. A bad last entry leaves the original browser cache intact.",
    authority:
      "ADRs 0047 and 0062, the snapshot helpers and the hydration guide.",
    limits:
      "A composed service-free RPC registry and a seeded browser. Two known profiles surround an optional mix of server states. Corrupt one final key, query status, promise or profile after serialization.",
  },
  histories: {
    enumerated,
    states: [...states, ...faults.map((fault) => `restore-${fault}`)],
  },
  label: ({ entries, fault }) => [fault, ...entries].join("-"),
  reached: ({ entries, fault }) => [...entries, `restore-${fault}`],
  ...effectChecks(id, expectedTransfer, observeTransfer),
  calibrations: [
    corruptObservation(id, "unknown-ready", {
      name: "partial import before unknown entry",
      checkpoint: "size",
      value: 2,
    }),
    corruptObservation(id, "none-foreign", {
      name: "included a paused mutation",
      checkpoint: "mutations",
      value: 1,
    }),
  ],
});

const composition = "profile-registry";

const sources = [
  "derived",
  "manual",
  "tenant",
  "copy",
  "custom",
  "reordered",
] as const;

type Sources = readonly (typeof sources)[number][];

const compositions: Sources[] = [
  [],
  ...sources.flatMap((first) => [
    [first],
    ...sources.map((second) => [first, second]),
  ]),
];

const expectedRegistration = (entries: Sources) => {
  if (entries.includes("copy")) {
    return { outcome: "UnencodableSchema", identifiesRegistry: true };
  }

  const groups = {
    tenant: "tenant",
    manual: "default",
    derived: "default",
    custom: "custom",
    reordered: "custom",
    copy: "invalid",
  };

  const namespaces = new Set(entries.map((source) => groups[source]));

  if (entries.length !== namespaces.size) {
    return { outcome: "DuplicateCodec" };
  }

  return {
    outcome: "registered",
    matches: [
      namespaces.has("default"),
      namespaces.has("tenant"),
      false,
      namespaces.has("custom"),
    ],
    manual: [true, false, false, false],
  };
};

const inspectRegistration = (entries: Sources) =>
  Effect.sync(() => {
    const derived = makeProfileRegistry();
    const leaf = profileTree.profile.read;

    const tenant = createRpcQueryUtils(profileGroup, {
      keyPrefix: ["tenant"],
      client: makeUnusedRpcClient(profileGroup),
    }).profile.read;

    const manual = queryViewCodec(leaf, "query", Profile);

    const codecs = {
      derived,
      manual,
      tenant: queryViewCodec(tenant, "query", Profile),
      copy: { ...derived },
      custom: customProfileCodec(),
      reordered: createHydrationRegistry([customProfileCodec(reorderedScope)]),
    };

    const input = { id: 1 };

    const keys = [
      leaf.queryKey({ input }),
      tenant.queryKey({ input }),
      [...leaf.queryKey({ input }), "extra"],
      [...reorderedScope, "query", input],
    ];

    try {
      const registry = createHydrationRegistry(
        entries.map((source) => codecs[source])
      );

      return {
        outcome: "registered",
        matches: keys.map(registry.matches),
        manual: keys.map(manual.matches),
      };
    } catch (error) {
      if (error instanceof HydrationCodecError) {
        return error.code === "UnencodableSchema"
          ? {
              outcome: error.code,
              identifiesRegistry: /registr(?:y|ies|ation)/iu.test(
                error.message
              ),
            }
          : { outcome: error.code };
      }

      throw error;
    }
  });

oracleProperty({
  owns: [
    "src/core/query-prefix-index.ts#indexHashedPrefixes",
    "src/core/hydration.ts#makeCodec",
    "src/core/hydration.ts#queryViewCodec",
    "src/core/hydration.ts#createHydrationRegistry",
    "src/core/hydration.ts#buildHydrationRegistry",
  ],
  law: {
    statement:
      "One codec per namespace, path and view. A derived registry and its manual equivalent conflict in either order. Rejection of a structural copy identifies the invalid registration. A separate tenant remains independent. Custom prefixes with reordered object fields still conflict across nested registries.",
    authority: "ADR 0047 decisions 4 and 5 and the query key layout.",
    limits:
      "All sequences of up to two package registries, manual profile codecs, prefixed and custom codecs and unregistered structural copies. Inspect matches for all namespaces and a key with excess segments.",
  },
  histories: { enumerated: compositions, states: [...sources] },
  label: (entries) => entries.join("-") || "empty",
  reached: (entries) => [...entries],
  ...effectChecks(composition, expectedRegistration, inspectRegistration),
  calibrations: [
    corruptObservation(composition, "reordered-custom", {
      name: "ignored a duplicate with reordered fields",
      checkpoint: "outcome",
      value: "registered",
    }),
    corruptObservation(composition, "manual-derived", {
      name: "accepted duplicate registration",
      checkpoint: "outcome",
      value: "registered",
    }),
  ],
});
