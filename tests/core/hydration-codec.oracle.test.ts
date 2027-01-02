import { oracleProperty } from "@tanstack/oracles";
import * as Effect from "effect/Effect";

import {
  createContractHydrationRegistry,
  HydrationCodecError,
} from "#effect-api-query";
import type { HydrationCodecErrorCode } from "#effect-api-query";
import {
  createHydrationRegistry,
  infiniteQueryCodec,
} from "#effect-api-query/advanced";

import { captureThrown } from "../fixtures/async";
import {
  registrationFailure,
  roundTripCallbacks,
  roundTripJson,
} from "../fixtures/hydration";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import {
  profile,
  restoredProfile,
  profileFields,
  profileGroup,
  profileTree,
  profileWire,
  customProfileCodec,
} from "../fixtures/profile-snapshot";
import { makeHydrationClients } from "../fixtures/query-cache";
import { Profile } from "../types/docs-hydration-rich";
import { Cursor } from "../types/docs-hydration-views";

const infinite = "infinite-hydration";
const modes = ["native", "registered", "contract"] as const;
const sequences = [[], [1], [3, 1, 2], [2, 2, 5]];
const cases = modes.flatMap((mode) => sequences.map((ids) => ({ mode, ids })));

type History = (typeof cases)[number];

const offsets = [0n, 9_007_199_254_740_993n, 71n];

const expectedPages = ({ ids }: History) => {
  const pages = ids.map((id) => profileFields(profile(id)));
  const params = offsets.slice(0, ids.length);

  return {
    wire: {
      pages: pages.map(profileWire),
      pageParams: params.map((offset) => ({ offset: String(offset) })),
    },
    pages,
    params,
    retained: true,
  };
};

const restorePages = Effect.fnUntraced(function* restorePages({
  mode,
  ids,
}: History) {
  const { server, browser } = yield* makeHydrationClients();
  const leaf = profileTree.profile.read;

  const { queryKey } = leaf.infiniteOptions({
    initialPageParam: new Cursor({ offset: 0n }),
    input: (cursor) => ({ id: Number(cursor.offset) }),
    getNextPageParam: () => null,
  });

  const data = {
    pages: ids.map(profile),
    pageParams: offsets
      .slice(0, ids.length)
      .map((offset) => new Cursor({ offset })),
  };

  server.setQueryData(queryKey, data);

  const codec = infiniteQueryCodec(leaf, { page: Profile, pageParam: Cursor });

  const wire =
    mode === "native"
      ? roundTripCallbacks(codec, server, browser)
      : yield* roundTripJson(
          mode === "registered"
            ? createHydrationRegistry([codec])
            : createContractHydrationRegistry(profileGroup, {
                paths: { "profile.read": { infinite: { pageParam: Cursor } } },
              }),
          server,
          browser
        );

  const restored = browser.getQueryData(queryKey);

  return {
    wire: wire.queries[0]?.state.data,
    pages: restored?.pages.map(restoredProfile),
    params: restored?.pageParams.map((cursor) =>
      cursor instanceof Cursor ? cursor.offset : null
    ),
    retained: server.getQueryData(queryKey) === data,
  };
});

oracleProperty({
  owns: [
    "src/core/hydration.ts#infiniteQueryCodec",
    "src/core/hydration.ts#hydrationCallbacks",
    "src/core/hydration.ts#compileHydrationCodec",
    "src/core/hydration.ts#buildHydrationRegistry",
  ],
  law: {
    statement:
      "An infinite snapshot carries every page and cursor in order through JSON. Native callbacks, manual registration and a contract override restore the original types and keep the server cache intact.",
    authority:
      "ADR 0047 decisions 2, 3 and 5 and the infinite and callback round trips in hydration.test.ts.",
    limits:
      "Service-free RPC profiles and bigint cursor offsets. Empty, single, reordered and repeated pages. Inspect both arrays before and after decoding.",
  },
  histories: { enumerated: cases, states: modes },
  label: ({ mode, ids }) => [mode, ...ids].join("-"),
  reached: ({ mode }) => [mode],
  ...effectChecks(infinite, expectedPages, restorePages),
  calibrations: [
    corruptObservation(infinite, "registered-2-2-5", {
      name: "merged repeated pages",
      checkpoint: "pages",
      value: [],
    }),
    corruptObservation(infinite, "native-3-1-2", {
      name: "rounded a cursor",
      checkpoint: "params",
      value: [0n, 9_007_199_254_740_992n, 71n],
    }),
    corruptObservation(infinite, "contract", {
      name: "omitted empty arrays",
      checkpoint: "wire",
      value: {},
    }),
  ],
});

const validation = "manual-codec-validation";
const fields = ["prefix", "schema", "matches"] as const;
const faults = ["absent", "malformed"] as const;

const invalid = [
  ...fields.flatMap((field) => faults.map((fault) => ({ field, fault }))),
  { field: "entry", fault: "array" } as const,
  { field: "entry", fault: "callable" } as const,
];

const invalidEntry = ({ field, fault }: (typeof invalid)[number]) => {
  const entry = { ...customProfileCodec() };

  if (field === "entry") {
    return fault === "array"
      ? Object.assign([], entry)
      : Object.assign(() => true, entry);
  }

  if (fault === "absent") {
    Reflect.deleteProperty(entry, field);
  } else {
    Reflect.set(entry, field, false);
  }

  return entry;
};

oracleProperty({
  owns: [
    "src/core/hydration.ts#isHydrationCodec",
    "src/core/hydration.ts#createHydrationRegistry",
  ],
  law: {
    statement:
      "A manual codec must be an object with an array prefix, a schema and a matcher. A partial or malformed entry fails immediately with a hydration registry diagnostic.",
    authority:
      "ADR 0047 decisions 4 and 5 and the public HydrationCodec contract.",
    limits:
      "Remove or corrupt one required member, or attach all three to an array or function as JavaScript can do.",
  },
  histories: {
    enumerated: invalid,
    states: [...fields, ...faults, "entry", "array", "callable"],
  },
  label: ({ field, fault }) => [field, fault].join("-"),
  reached: ({ field, fault }) => [field, fault],
  ...effectChecks(
    validation,
    () => ({ outcome: "UnencodableSchema", identifiesRegistry: true }),
    (history: (typeof invalid)[number]) =>
      Effect.sync(() => {
        const entry = invalidEntry(history);

        return registrationFailure(
          captureThrown(HydrationCodecError, () =>
            createHydrationRegistry([entry])
          )
        );
      })
  ),
  calibrations: [
    corruptObservation(validation, "schema-absent", {
      name: "delayed rejection",
      checkpoint: "outcome",
      value: "registered",
    }),
  ],
});

const diagnostic = "hydration-codec-diagnostics";

const codes = [
  "DuplicateCodec",
  "UnknownQuery",
  "UnsettledQuery",
  "InvalidKeyPrefix",
  "InvalidContractPath",
  "UnknownPath",
  "UnencodableSchema",
] as const satisfies readonly HydrationCodecErrorCode[];

const issues = codes.map((code) => ({ code }));

oracleProperty({
  owns: ["src/core/hydration.ts#defaultErrorMessages"],
  law: {
    statement:
      "Every documented hydration error code produces a named, tagged Error with a non-empty default message. Supplied path, view, cause and message reach the caller.",
    authority:
      "ADR 0047 decision 4 and the public HydrationCodecError constructor.",
    limits:
      "Construct each diagnostic directly with and without details. Wording is unconstrained.",
  },
  histories: { enumerated: issues, states: codes },
  label: ({ code }) => code,
  reached: ({ code }) => [code],
  ...effectChecks(
    diagnostic,
    ({ code }: (typeof issues)[number]) => ({
      code,
      tag: "HydrationCodecError",
      name: "HydrationCodecError",
      described: true,
      details: ["profile.read", "infinite", "cursor", true],
    }),
    ({ code }) =>
      Effect.sync(() => {
        const base = new HydrationCodecError(code);

        const error = new HydrationCodecError(code, {
          path: "profile.read",
          view: "infinite",
          message: "cursor",
          cause: base,
        });

        return {
          code: base.code,
          tag: base._tag,
          name: base.name,
          described: base instanceof Error && base.message.trim().length > 0,
          details: [
            error.path,
            error.view,
            error.message,
            error.cause === base,
          ],
        };
      })
  ),
  calibrations: [
    corruptObservation(diagnostic, "UnknownPath", {
      name: "lost diagnostic message",
      checkpoint: "described",
      value: false,
    }),
  ],
});
