import { oracleProperty } from "@tanstack/oracles";
import { dehydrate } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import {
  createContractHydrationRegistry,
  createRpcQueryUtils,
} from "#effect-api-query";

import { makeRpcTestClient } from "../fixtures/effect-rpc";
import {
  restoreSnapshot,
  roundTripJson,
  parseSnapshot,
} from "../fixtures/hydration";
import {
  expectedMetadata,
  expectedUnionViews,
  MetadataCase,
  makeDocumentViews,
  metadataApi,
  observeMetadata,
  observeUnionViews,
} from "../fixtures/hydration-views";
import type { UnionHistory } from "../fixtures/hydration-views";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import { makeHydrationClients } from "../fixtures/query-cache";

const rpc = "rpc-hydrated-values";

const samples = [
  ["absent", undefined],
  ["null", null],
  ["integer", 71n],
  ["text", "71"],
  ["negative", -9_007_199_254_740_993n],
] as const;

const events = samples.map(([, value]) => value);

interface NamedHistory extends UnionHistory {
  readonly label: string;
}

const histories: NamedHistory[] = samples.flatMap(([label, last]) => [
  { label, last, earlier: [] },
  { label, last, earlier: events },
]);

oracleProperty({
  owns: [
    "src/core/cached-data-codec.ts#adaptStreamedElement",
    "src/core/cached-data-codec.ts#adaptQueryData",
    "src/core/cached-data-codec.ts#adaptUndefined",
  ],
  law: {
    statement:
      "After an RPC result and a stream ending in the same value cross JSON, query and live contain the last value, replacing undefined with null. Accumulated data preserves every element, including undefined, null, bigints and their string lookalikes.",
    authority: "ADR 0012 and ADR 0047 decision 3.",
    limits:
      "One unary read, a completed live subscription and an unbounded accumulated stream from a service-free RPC union. Compare a single emission with a preceding mixed history.",
  },
  histories: { enumerated: histories, states: samples.map(([label]) => label) },
  label: ({ label, earlier }) => `${label}-${earlier.length}`,
  reached: ({ label }) => [label],
  ...effectChecks(rpc, expectedUnionViews, (history: NamedHistory) =>
    observeUnionViews(history)
  ),
  calibrations: [
    corruptObservation(rpc, "absent-0", {
      name: "dropped successful absence",
      checkpoint: "size",
      value: 1,
    }),
    corruptObservation(rpc, "integer-0", {
      name: "coerced bigint to text",
      checkpoint: "live",
      value: "71",
    }),
  ],
});

const http = "metadata-projection";
const globals = MetadataCase.fields.global.literals;
const locals = MetadataCase.fields.local.literals;

const cases = globals.flatMap((global) =>
  locals.map((local) => ({ global, local, etag: '"v1"', version: "v2" }))
);

oracleProperty({
  owns: [
    "src/core/hydration.ts#compileHydrationCodec",
    "src/core/contract-hydration.ts#makeAllowedHeadersCodec",
    "src/core/contract-hydration.ts#makeMetadataCodec",
    "src/core/contract-hydration.ts#deriveHttpMetadataCodec",
  ],
  law: {
    statement:
      "HTTP metadata is opt-in. A path can inherit, override or disable a global allowlist without affecting siblings. Each direction independently selects only the configured raw headers, ignoring case. Restore a frozen envelope and frozen headers.",
    authority: "ADR 0058 decision 1 and ADR 0047 decisions 2 and 3.",
    limits:
      "Two endpoints share a contract. Exercise an omitted view, explicit opt-out, empty and non-empty lists. Replace raw headers after serialization so decoding sees an independent record.",
  },
  histories: {
    enumerated: cases,
    states: [
      ...globals.map((v) => `global-${v}`),
      ...locals.map((v) => `local-${v}`),
    ],
  },
  label: ({ global, local }) => `${global}-${local}`,
  reached: ({ global, local }) => [`global-${global}`, `local-${local}`],
  ...effectChecks(http, expectedMetadata, observeMetadata),
  calibrations: [
    corruptObservation(http, "default-inherit", {
      name: "registered metadata by default",
      checkpoint: "registered",
      value: [true, true],
    }),
    corruptObservation(http, "both-empty", {
      name: "thawed metadata",
      checkpoint: "frozen",
      value: false,
    }),
  ],
});

const nullable = "optional-query-codecs";

const ExplicitNull = Schema.Literal("explicit-null").pipe(
  Schema.decodeTo(
    Schema.Null,
    SchemaTransformation.transform({
      decode: () => null,
      encode: () => "explicit-null" as const,
    })
  )
);

const optionalGroup = RpcGroup.make(
  Rpc.make("optional", { success: Schema.UndefinedOr(Schema.String) }),
  Rpc.make("declared", {
    success: Schema.Union([Schema.Undefined, ExplicitNull, Schema.String]),
  }),
  Rpc.make("empty", { success: Schema.Void })
);

const observeOptional = Effect.fnUntraced(function* observeOptional(
  present: boolean
) {
  const result = present ? "present" : undefined;

  const client = yield* makeRpcTestClient(optionalGroup, {
    optional: () => Effect.succeed(result),
    declared: () => Effect.succeed(result ?? null),
    empty: () => Effect.void,
  });

  const tree = createRpcQueryUtils(optionalGroup, { client });
  const { server, browser } = yield* makeHydrationClients();

  const options = [
    tree.optional.queryOptions(),
    tree.declared.queryOptions(),
    tree.empty.queryOptions(),
  ] as const;

  const [optional, declared, empty] = options;
  yield* Effect.promise(async () => {
    await server.query(optional);
    await server.query(declared);
    await server.query(empty);
  });

  const state = yield* roundTripJson(
    createContractHydrationRegistry(optionalGroup),
    server,
    browser
  );

  return {
    explicit: JSON.stringify(state.queries.map((q) => q.state.data)).includes(
      '"explicit-null"'
    ),
    data: options.map((o) => browser.getQueryData(o.queryKey)),
  };
});

oracleProperty({
  owns: [
    "src/core/cached-data-codec.ts#adaptQueryData",
    "src/core/cached-data-codec.ts#adaptUndefined",
  ],
  law: {
    statement:
      "An absent optional result and a void success both restore as null. If the contract encodes null itself, invoke its codec and preserve its representation.",
    authority:
      "ADRs 0012 and 0047 decision 3 and the explicit null codec on this contract.",
    limits:
      "Exercise a string, its absence, a contractual null with a distinct JSON marker, and a void result in the same snapshot.",
  },
  histories: { enumerated: [false, true], states: ["present", "absent"] },
  label: (present) => (present ? "present" : "absent"),
  reached: (present) => [present ? "present" : "absent"],
  ...effectChecks(
    nullable,
    (present: boolean) => ({
      explicit: !present,
      data: present ? ["present", "present", null] : [null, null, null],
    }),
    observeOptional
  ),
  calibrations: [
    corruptObservation(nullable, "absent", {
      name: "skipped the declared null encoder",
      checkpoint: "explicit",
      value: false,
    }),
  ],
});

const statuses = "metadata-status";
const endpoints = ["read", "other"] as const;

const statusCases = endpoints.flatMap((endpoint) =>
  [200, 201].flatMap((status) =>
    (["doc", true] as const).map((data) => ({ endpoint, status, data }))
  )
);

type StatusCase = (typeof statusCases)[number];

const expectedStatus = ({ endpoint, status, data }: StatusCase) => {
  const valid =
    endpoint === "other" && status === 201 ? data === true : data === "doc";

  return valid
    ? { restored: { status, data, headers: {} } }
    : { rejected: true };
};

const observeStatus = Effect.fnUntraced(function* observeStatus({
  endpoint,
  status,
  data,
}: StatusCase) {
  const docs = yield* makeDocumentViews();

  const registry = createContractHydrationRegistry(metadataApi, {
    views: { metadata: { headers: [] } },
  });

  const key = docs[endpoint].metadataKey();
  const { server, browser } = yield* makeHydrationClients();
  server
    .getQueryCache()
    .build(server, { queryKey: key })
    .setData({ status, data, headers: {} }, { manual: true });
  const snapshot = dehydrate(server);
  const result = yield* Effect.result(registry.encodeQueries(snapshot.queries));

  if (Result.isFailure(result)) {
    return { rejected: Schema.isSchemaError(result.failure) };
  }

  const state = parseSnapshot(
    JSON.stringify({ ...snapshot, queries: result.success })
  );

  yield* restoreSnapshot(registry, browser, state);

  return { restored: browser.getQueryData(key) };
});

oracleProperty({
  owns: ["src/core/contract-hydration.ts#deriveHttpMetadataCodec"],
  law: {
    statement:
      "Retain a successful response status when one body codec applies. When the contract distinguishes statuses, select only the matching codec and reject an incompatible cached body.",
    authority:
      "ADRs 0024 and 0047 decision 3 and the HTTP status selection contract tests.",
    limits:
      "One string endpoint and one endpoint returning a string for 200 or a boolean for 201. Check both statuses against both body types before transfer.",
  },
  histories: { enumerated: statusCases, states: [...endpoints, "200", "201"] },
  label: ({ endpoint, status, data }) =>
    `${endpoint}-${status}-${String(data)}`,
  reached: ({ endpoint, status }) => [endpoint, String(status)],
  ...effectChecks(statuses, expectedStatus, observeStatus),
  calibrations: [
    corruptObservation(statuses, "other-201-doc", {
      name: "accepted an incompatible body",
      checkpoint: "rejected",
      value: false,
    }),
  ],
});
