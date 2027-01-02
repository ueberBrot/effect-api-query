import { describe, expect, it } from "@effect/vitest";
import { hashKey, QueryClient } from "@tanstack/query-core";
import type { Query, QueryKey } from "@tanstack/query-core";
import * as Schema from "effect/Schema";

import { configureUtils, skipToken } from "#effect-api-query";
import { prepareInput } from "#effect-api-query/advanced";

import {
  Input,
  defaultMaxEventSize,
  http,
  rejectionsOf,
  expectedRejections,
  rpc,
  makeConfiguredRpc,
  defaults,
} from "../fixtures/stream-policies";
import { RefetchMode } from "../fixtures/stream-publications";

const Deadline = Schema.optional(Schema.Literals([20, 50]));

const LivePolicy = Schema.Struct({ coalesceMs: Deadline });

const StreamedPolicy = Schema.Struct({
  maxChunks: Schema.Literals([2, 3, "unbounded"]),
  refetchMode: Schema.optional(RefetchMode),
  publicationBatchSize: Schema.optional(Schema.Literals([1, 2])),
  publicationMaxWaitMs: Deadline,
});

const Decoder = Schema.Struct({
  sseOptions: Schema.optional(
    Schema.Struct({
      maxEventSize: Schema.optional(
        Schema.Literals([128, defaultMaxEventSize])
      ),
      dispatchEmptyNamedEvents: Schema.optional(Schema.Boolean),
    })
  ),
});

const Policies = Schema.Struct({
  input: Input,
  live: LivePolicy,
  streamed: StreamedPolicy,
  decoder: Decoder,
});

const policiesByView = ({
  live: { coalesceMs },
  streamed: {
    maxChunks,
    refetchMode = "reset",
    publicationBatchSize = 1,
    publicationMaxWaitMs,
  },
  decoder: { sseOptions },
}: Pick<typeof Policies.Type, "live" | "streamed" | "decoder">) => {
  const history = [
    maxChunks,
    refetchMode,
    publicationBatchSize,
    publicationBatchSize === 1 ? 0 : (publicationMaxWaitMs ?? 0),
  ];

  const decoder = [
    sseOptions?.maxEventSize ?? defaultMaxEventSize,
    sseOptions?.dispatchEmptyNamedEvents ?? false,
  ];

  return {
    rpcLive: [coalesceMs ?? 0],
    rpcStreamed: history,
    httpLive: [coalesceMs ?? 0, ...decoder],
    httpStreamed: [...history, ...decoder],
  };
};

const describeEntries = (policies: typeof Policies.Type) => {
  const { input, live, streamed, decoder } = policies;
  const request = { query: input };
  const preparedInput = prepareInput(rpc.watch, input);
  const preparedRequest = prepareInput(http.watch, request);
  const httpLive = { ...live, ...decoder };
  const httpStreamed = { ...streamed, ...decoder };
  const policy = policiesByView(policies);

  return [
    {
      identity: ["rpcLive", input, ...policy.rpcLive],
      key: rpc.watch.liveKey({ input, ...live }),
      options: rpc.watch.liveOptions({ input: preparedInput, ...live }),
    },
    {
      identity: ["rpcStreamed", input, ...policy.rpcStreamed],
      key: rpc.watch.streamedKey({ input: preparedInput, ...streamed }),
      options: rpc.watch.streamedOptions({ input, ...streamed }),
    },
    {
      identity: ["httpLive", input, ...policy.httpLive],
      key: http.watch.liveKey({ input: request, ...httpLive }),
      options: http.watch.liveOptions({ input: preparedRequest, ...httpLive }),
    },
    {
      identity: ["httpStreamed", input, ...policy.httpStreamed],
      key: http.watch.streamedKey({ input: preparedRequest, ...httpStreamed }),
      options: http.watch.streamedOptions({ input: request, ...httpStreamed }),
    },
  ];
};

const Entries = Schema.NonEmptyArray(Policies).check(Schema.isMaxLength(6));

const skippedEntries = [
  [rpc.watch.liveOptions({ input: skipToken }), "rpcLive"],
  [
    rpc.watch.streamedOptions({ input: skipToken, maxChunks: 2 }),
    "rpcStreamed",
  ],
  [http.watch.liveOptions({ input: skipToken }), "httpLive"],
  [
    http.watch.streamedOptions({ input: skipToken, maxChunks: 2 }),
    "httpStreamed",
  ],
] as const;

const decoderDefaults = { sseOptions: { maxEventSize: 128 } } as const;

const configuredRpc = makeConfiguredRpc();

const configuredHttp = configureUtils(http, {
  ...defaults,
  paths: {
    watch: { live: decoderDefaults, streamed: decoderDefaults },
  },
});

const Filter = Schema.Struct({
  input: Schema.optional(Input),
  newsOnly: Schema.Boolean,
  live: LivePolicy,
  streamed: Schema.Struct({
    ...StreamedPolicy.fields,
    maxChunks: Schema.optionalKey(StreamedPolicy.fields.maxChunks),
  }),
  decoder: Decoder,
});

const Numeric = Schema.Union([
  Schema.Literals([
    -1,
    0,
    1,
    1.5,
    2_147_483_647,
    2_147_483_648,
    Number.MAX_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER + 1,
  ]),
  Schema.Int,
  // oxlint-disable-next-line effecttsgo/schema-number
  Schema.Number,
]);

const isNews = (key: QueryKey) => hashKey(key).includes("news");

describe("stream policies", () => {
  it.prop(
    "shares a cache entry exactly when input and effective policy are equal",
    { policies: Entries },
    ({ policies }) => {
      const entries = policies.flatMap(describeEntries);

      for (const { identity, key, options } of entries) {
        expect(key).toStrictEqual(options.queryKey);

        expect(
          entries.filter((entry) => hashKey(entry.key) === hashKey(key))
        ).toStrictEqual(
          entries.filter(
            (entry) => hashKey(entry.identity) === hashKey(identity)
          )
        );
      }
    }
  );

  it.prop(
    "filters a view by input and by the configured policy with overrides",
    { policies: Entries, filter: Filter },
    ({ policies, filter: { input, newsOnly, live, streamed, decoder } }) => {
      const queryClient = new QueryClient();
      const entries = policies.flatMap(describeEntries);

      const cachedKeys: readonly QueryKey[] = [
        ...entries.map(({ key }) => key),
        ...skippedEntries.map(([{ queryKey }]) => queryKey),
      ];

      for (const key of cachedKeys) {
        queryClient.setQueryData(key, []);
      }

      const selectedPolicy = policiesByView({
        live: { ...defaults.live, ...live },
        streamed: { ...defaults.streamed, ...streamed },
        decoder: { ...decoderDefaults, ...decoder },
      });

      const rpcInput = input && { input };
      const httpInput = input && { input: { query: input } };
      const liveView = { view: "live", ...live } as const;
      const streamedView = { view: "streamed", ...streamed } as const;

      for (const exact of [false, true]) {
        const native = {
          exact,
          predicate: ({ queryKey }: Query) => !newsOnly || isNews(queryKey),
        };

        const filters = {
          rpcLive: configuredRpc.watch.queryFilter({
            ...native,
            ...rpcInput,
            ...liveView,
          }),
          rpcStreamed: configuredRpc.watch.queryFilter({
            ...native,
            ...rpcInput,
            ...streamedView,
          }),
          httpLive: configuredHttp.watch.queryFilter({
            ...native,
            ...httpInput,
            ...liveView,
            ...decoder,
          }),
          httpStreamed: configuredHttp.watch.queryFilter({
            ...native,
            ...httpInput,
            ...streamedView,
            ...decoder,
          }),
        };

        for (const view of [
          "rpcLive",
          "rpcStreamed",
          "httpLive",
          "httpStreamed",
        ] as const) {
          const hasPolicy =
            Object.keys(view.endsWith("Live") ? live : streamed).length > 0 ||
            (view.startsWith("http") && Object.keys(decoder).length > 0);

          const selected = entries
            .filter(({ identity: [entryView, entryInput, ...policy], key }) => {
              const isComplete =
                input !== undefined &&
                (hasPolicy || policy.every((part) => part === 0));

              return (
                entryView === view &&
                (!exact || isComplete) &&
                (!newsOnly || isNews(key)) &&
                (input === undefined ||
                  hashKey([entryInput]) === hashKey([input])) &&
                (!hasPolicy ||
                  hashKey(policy) === hashKey(selectedPolicy[view]))
              );
            })
            .map(({ key }) => key);

          const skipped = skippedEntries.flatMap(
            ([{ queryKey }, skippedView]) =>
              skippedView === view &&
              !newsOnly &&
              !hasPolicy &&
              input === undefined
                ? [queryKey]
                : []
          );

          expect(
            new Set(
              queryClient
                .getQueryCache()
                .findAll(filters[view])
                .map(({ queryHash }) => queryHash)
            )
          ).toStrictEqual(
            new Set([...selected, ...skipped].map((key) => hashKey(key)))
          );
        }
      }
    },
    { arbitrary: { runs: 50 } }
  );

  it.prop(
    "accepts numeric policies exactly in their documented integer ranges",
    { value: Numeric },
    ({ value }) => {
      expect(rejectionsOf(value)).toStrictEqual(expectedRejections(value));
    }
  );
});
