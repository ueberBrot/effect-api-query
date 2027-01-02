import { oracleProperty } from "@tanstack/oracles";
import * as Effect from "effect/Effect";

import { configureUtils, skipToken } from "#effect-api-query";

import { filterChecks } from "../fixtures/filter-oracle";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import {
  makeConfiguredRpc,
  http,
  expectedRejections,
  policyOutcome,
  defaultMaxEventSize,
  rejectionsOf,
  defaults,
  rpc,
  inputlessStreams,
} from "../fixtures/stream-policies";

const inputless = inputlessStreams.watch;

const news = { channel: "news" } as const;
const inputs = [news, { ...news, locale: "en" }, { channel: "audit" }] as const;

const live = [
  { name: "instant", options: {} },
  { name: "slow", options: { coalesceMs: 20 } },
  { name: "slower", options: { coalesceMs: 50 } },
] as const;

const streamed = [
  { name: "single", options: { maxChunks: 2 } },
  { name: "batch", options: { maxChunks: 2, publicationBatchSize: 2 } },
  {
    name: "timed",
    options: {
      maxChunks: 2,
      publicationBatchSize: 2,
      publicationMaxWaitMs: 20,
    },
  },
  {
    name: "append",
    options: { maxChunks: 2, refetchMode: "append", publicationBatchSize: 2 },
  },
  { name: "all", options: { maxChunks: "unbounded", publicationBatchSize: 2 } },
] as const;

const inherited = [
  { policy: "any", options: { view: "live" } },
  { policy: "instant", options: { view: "live", coalesceMs: undefined } },
  { policy: "slower", options: { view: "live", coalesceMs: 50 } },
  { policy: "any", options: { view: "streamed" } },
  { policy: "batch", options: { view: "streamed", maxChunks: 2 } },
  { policy: "append", options: { view: "streamed", refetchMode: "append" } },
  {
    policy: "single",
    options: {
      view: "streamed",
      publicationBatchSize: 1,
      publicationMaxWaitMs: 20,
    },
  },
  { policy: "all", options: { view: "streamed", maxChunks: "unbounded" } },
] as const;

const standalone = [
  { policy: "any", options: { view: "live" } },
  { policy: "slow", options: { view: "live", coalesceMs: 20 } },
  { policy: "any", options: { view: "streamed" } },
  { policy: "single", options: { view: "streamed", maxChunks: 2 } },
  {
    policy: "timed",
    options: {
      view: "streamed",
      maxChunks: 2,
      refetchMode: "reset",
      publicationBatchSize: 2,
      publicationMaxWaitMs: 20,
    },
  },
] as const;

const selectors = [
  ...inherited.map((choice) => ({ ...choice, configured: true as const })),
  ...standalone.map((choice) => ({ ...choice, configured: false as const })),
];

const scopes = ["all", "news", "inputless"] as const;

const histories = selectors.flatMap((selector) =>
  scopes.flatMap((scope) =>
    [false, true].map((exact) => ({ selector, scope, exact }))
  )
);

type History = (typeof histories)[number];

const model = ({
  selector: {
    options: { view },
    policy,
  },
  scope,
  exact,
}: History) => {
  if (scope === "all" && exact) {
    return policy === "any" ? ["skipped"] : [];
  }

  const names = (view === "live" ? live : streamed)
    .map(({ name }) => name)
    .filter((name) =>
      policy === "any" ? !exact || name === "instant" : name === policy
    );

  if (scope === "inputless") {
    return names;
  }

  const matches = inputs.flatMap((_, index) =>
    scope === "all" || index === 0
      ? names.map((name) => `${index}-${name}`)
      : []
  );

  return scope === "all" && policy === "any"
    ? [...matches, "skipped"]
    : matches;
};

oracleProperty({
  ...filterChecks(
    "stream-policy",
    histories,
    model,
    ({ selector, scope }, seed) => {
      const { watch } = rpc;

      for (const [index, input] of inputs.entries()) {
        for (const { name, options } of live) {
          seed(watch.liveKey({ input, ...options }), `${index}-${name}`);
        }

        for (const { name, options } of streamed) {
          seed(watch.streamedKey({ input, ...options }), `${index}-${name}`);
        }
      }

      seed(watch.liveOptions({ input: skipToken }).queryKey, "skipped");
      seed(
        watch.streamedOptions({ input: skipToken, maxChunks: 2 }).queryKey,
        "skipped"
      );

      for (const { name, options } of live) {
        seed(inputless.liveKey(options), name);
      }

      for (const { name, options } of streamed) {
        seed(inputless.streamedKey(options), name);
      }

      return (native) => {
        if (scope === "inputless") {
          return selector.configured
            ? configureUtils(inputlessStreams, defaults).watch.queryFilter({
                ...native,
                ...selector.options,
              })
            : inputless.queryFilter({ ...native, ...selector.options });
        }

        const filter = scope === "news" ? { ...native, input: news } : native;

        return selector.configured
          ? makeConfiguredRpc().watch.queryFilter({
              ...filter,
              ...selector.options,
            })
          : watch.queryFilter({ ...filter, ...selector.options });
      };
    },
    {
      nativePrefix: ({ selector, scope, exact }) =>
        !exact && scope !== "news" && selector.policy === "any",
    }
  ),
  owns: [
    "src/core/utility-tree.ts#matchLeafSegments",
    "src/core/utility-tree.ts#createLeafFilter",
    "src/core/streamed-query.ts#prepareStreamFilter",
    "src/core/streamed-query.ts#prepareStream",
    "src/core/streamed-query.ts#prepareAccumulatedPolicy",
    "src/core/streamed-query.ts#prepareLivePolicy",
  ],
  law: {
    statement:
      "For every stream filter, match the complete selected policy across eligible inputs. Exact filters require the entire key, including an empty live policy when applicable. A plain view prefix preserves the native predicate unchanged.",
    authority:
      "ADRs 0051 and 0054 and tests/core/stream-policies.test.ts, configured policy with overrides",
    limits:
      "RPC live and accumulated keys, skipped and inputless streams, plain and configured retention, batching and refetch overrides.",
  },
});

const numericPolicy = "stream-policy-bounds";

const limits = [
  "-Infinity",
  "-1",
  "-0",
  "0",
  "0.5",
  "1",
  "1.5",
  "2147483647",
  "2147483648",
  "9007199254740991",
  "9007199254740992",
  "NaN",
  "Infinity",
].map((literal) => ({ literal }));

type Limit = (typeof limits)[number];

oracleProperty({
  owns: [
    "src/core/streamed-query.ts#isPositiveSafeInteger",
    "src/core/streamed-query.ts#deadlineOption",
    "src/core/streamed-query.ts#prepareAccumulatedPolicy",
    "src/core/streamed-query.ts#prepareLivePolicy",
    "src/http/streamed-query.ts#decoderOptions",
  ],
  law: {
    statement:
      "Retention, batch and SSE event sizes are positive safe integers. Deadlines also fit a signed 32-bit timer. Builders reject invalid settings even when the query is skipped or the deadline would have no effect on a one-item batch.",
    authority:
      "ADRs 0032, 0037 and 0039, the stream history guide and the policy range property.",
    limits:
      "RPC key and options builders, HTTP live and accumulated builders, finite boundaries, signed zero, fractions, infinities and NaN. No transport calls.",
  },
  histories: {
    enumerated: limits,
    states: limits.map(({ literal }) => literal),
  },
  label: ({ literal }) => literal,
  reached: ({ literal }) => [literal],
  ...effectChecks(
    numericPolicy,
    ({ literal }: Limit) => expectedRejections(Number(literal)),
    ({ literal }) => Effect.sync(() => rejectionsOf(Number(literal)))
  ),
  calibrations: [
    corruptObservation(numericPolicy, "2147483648", {
      name: "accepted a deadline beyond the timer limit",
      checkpoint: "coalesceMs",
      value: ["accepted", "accepted"],
    }),
  ],
});

const invalidSettings = "stream-policy-invalid-enums";
const malformed = ["mode", "dispatch", "no-limit"] as const;

const invalidCases = malformed.map((kind) => ({ kind }));

type InvalidCase = (typeof invalidCases)[number];

const invalidPolicy = ({ kind }: InvalidCase) =>
  Effect.sync(() => {
    if (kind === "dispatch") {
      const request = { input: { query: news }, sseOptions: {} };
      Reflect.set(request.sseOptions, "dispatchEmptyNamedEvents", "yes");

      return {
        builders: [
          () => http.watch.liveKey(request),
          () => http.watch.liveOptions(request),
          () => http.watch.queryFilter({ view: "live", ...request }),
        ].map(policyOutcome),
      };
    }

    const history = { input: news, maxChunks: 2 };

    if (kind === "mode") {
      Reflect.set(history, "refetchMode", "restart");
    } else {
      Reflect.deleteProperty(history, "maxChunks");
    }

    return {
      builders: [
        () => rpc.watch.streamedKey(history),
        () => rpc.watch.streamedOptions(history),
        () =>
          rpc.watch.queryFilter({
            view: "streamed",
            ...history,
            publicationBatchSize: 1,
          }),
      ].map(policyOutcome),
    };
  });

oracleProperty({
  owns: [
    "src/core/streamed-query.ts#prepareAccumulatedPolicy",
    "src/http/streamed-query.ts#decoderOptions",
  ],
  law: {
    statement:
      "Key, options and policy-bearing filter builders reject an unknown refetch mode, missing retention or a nonboolean SSE dispatch flag with the matching operation name.",
    authority:
      "ADRs 0024, 0032, 0037 and 0054 and the HTTP stream configuration contract.",
    limits:
      "A JavaScript caller with an invalid setting for the RPC history or HTTP SSE live view. No inherited policy or transport activity.",
  },
  histories: { enumerated: invalidCases, states: malformed },
  label: ({ kind }) => kind,
  reached: ({ kind }) => [kind],
  ...effectChecks(
    invalidSettings,
    ({ kind }: InvalidCase) => {
      const code = {
        mode: "InvalidRefetchMode",
        dispatch: "InvalidSseOptions",
        "no-limit": "InvalidMaxChunks",
      }[kind];

      return { builders: Array.from({ length: 3 }, () => `${code} for watch`) };
    },
    invalidPolicy
  ),
  calibrations: [
    corruptObservation(invalidSettings, "mode", {
      name: "accepted an unknown refetch mode",
      checkpoint: "builders",
      value: ["accepted"],
    }),
  ],
});

const decoderId = "stream-sse-keys";

const decoders = [
  {
    name: "defaults",
    options: {},
    expected: { maxEventSize: defaultMaxEventSize },
  },
  {
    name: "explicit",
    options: {
      maxEventSize: defaultMaxEventSize,
      dispatchEmptyNamedEvents: false,
    },
    expected: { maxEventSize: defaultMaxEventSize },
  },
  {
    name: "small",
    options: { maxEventSize: 128 },
    expected: { maxEventSize: 128 },
  },
  {
    name: "dispatch",
    options: { dispatchEmptyNamedEvents: true },
    expected: {
      maxEventSize: defaultMaxEventSize,
      dispatchEmptyNamedEvents: true,
    },
  },
] as const;

type Decoder = (typeof decoders)[number];

const inspectDecoder = ({ options }: Decoder) =>
  Effect.sync(() => {
    const { watch } = http;
    const input = { query: news };

    const snapshot = { sseOptions: options, coalesceMs: 10 };

    const accumulatedPolicy = {
      sseOptions: options,
      maxChunks: "unbounded",
      publicationBatchSize: 1,
      publicationMaxWaitMs: 20,
    } as const;

    const scoped = configureUtils(watch, {
      live: snapshot,
      streamed: accumulatedPolicy,
    });

    const request = { input, ...snapshot };
    const batch = { input, ...accumulatedPolicy };
    const direct = watch.liveOptions(request);
    const accumulated = watch.streamedOptions(batch);
    const single = watch.queryFilter({ view: "live", ...request });
    const all = watch.queryFilter({ view: "streamed", ...batch });

    return {
      live: [
        watch.liveKey(request).at(-1),
        direct.queryKey.at(-1),
        single.queryKey.at(-1),
        scoped.liveKey({ input }).at(-1),
      ],
      streamed: [
        watch.streamedKey(batch).at(-1),
        accumulated.queryKey.at(-1),
        all.queryKey.at(-1),
        scoped.streamedKey({ input }).at(-1),
      ],
      leaks: [direct, accumulated, single, all].some((object) =>
        [
          "coalesceMs",
          "sseOptions",
          "maxChunks",
          "publicationBatchSize",
          "publicationMaxWaitMs",
        ].some((key) => Object.hasOwn(object, key))
      ),
    };
  });

oracleProperty({
  owns: [
    "src/http/streamed-query.ts#decoderOptions",
    "src/core/streamed-query.ts#omitStreamPolicy",
    "src/core/streamed-query.ts#viewPolicyFields",
    "src/core/streamed-query.ts#isStreamPolicyOption",
    "src/core/streamed-query.ts#prepareStream",
    "src/core/streamed-query.ts#prepareStreamFilter",
    "src/core/streamed-query.ts#prepareLivePolicy",
    "src/core/streamed-query.ts#prepareAccumulatedPolicy",
  ],
  law: {
    statement:
      "Direct and configured keys, options and filters with a concrete input agree on the effective SSE decoder and publication identity. A one-item batch never waits. Remove decoder and stream policy fields before handing options and filters to Query Core.",
    authority:
      "ADRs 0024, 0032, 0037, 0039 and 0054, the SSE cached views and stream policy examples.",
    limits:
      "HTTP live and unbounded accumulated policies, default and explicit event sizes and dispatch flags. Inspect public builder outputs before executing a request.",
  },
  histories: { enumerated: decoders, states: decoders.map(({ name }) => name) },
  label: ({ name }) => name,
  reached: ({ name }) => [name],
  ...effectChecks(
    decoderId,
    ({ expected }: Decoder) => ({
      live: Array.from({ length: 4 }, () => ({ ...expected, coalesceMs: 10 })),
      streamed: Array.from({ length: 4 }, () => ({
        ...expected,
        maxChunks: null,
        refetchMode: "reset",
      })),
      leaks: false,
    }),
    inspectDecoder
  ),
  calibrations: [
    corruptObservation(decoderId, "defaults", {
      name: "leaked decoder options",
      checkpoint: "leaks",
      value: true,
    }),
  ],
});
