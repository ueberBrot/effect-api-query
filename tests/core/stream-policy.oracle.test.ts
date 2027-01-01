import { oracleProperty } from "@tanstack/oracles";

import { configureUtils, skipToken } from "#effect-api-query";

import { filterChecks } from "../fixtures/filter-oracle";
import {
  configuredRpc,
  defaults,
  rpc,
  inputlessStreams,
} from "../fixtures/stream-policies";

const inputless = inputlessStreams.watch;

const configured = configureUtils(inputlessStreams, defaults).watch;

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
            ? configured.queryFilter({ ...native, ...selector.options })
            : inputless.queryFilter({ ...native, ...selector.options });
        }

        const filter = scope === "news" ? { ...native, input: news } : native;

        return selector.configured
          ? configuredRpc.watch.queryFilter({ ...filter, ...selector.options })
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
