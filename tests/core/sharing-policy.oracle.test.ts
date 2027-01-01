import { differs, oracleProperty, pass } from "@tanstack/oracles";
import type { Observation } from "@tanstack/oracles";
import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

import { configureUtils, createRpcQueryUtils } from "#effect-api-query";

import { makeRpcTestClient } from "../fixtures/effect-rpc";
import { makeQueryClient } from "../fixtures/query-cache";

const group = RpcGroup.make(Rpc.make("read", { success: Schema.Unknown }));

type Policy = boolean | "callback";

interface Settings {
  client: Policy;
  key?: Policy;
  configured?: Policy;
  call?: Policy;
}

interface History {
  first: Settings;
  second: Settings;
  concurrent: boolean;
  shared: boolean;
  responseKind: "array" | "object" | "date";
}

const pairs = (first: Settings, second: Settings): History[] => {
  const flags = [false, true];
  const responseKinds: History["responseKind"][] = ["object", "array", "date"];

  return flags.flatMap((concurrent) =>
    flags.flatMap((shared) =>
      responseKinds.map((responseKind) => ({
        first,
        second,
        concurrent,
        shared,
        responseKind,
      }))
    )
  );
};

const label = (history: History) => JSON.stringify(history);

const states = [
  "sequential",
  "concurrent",
  "shared",
  "distinct",
  "array",
  "object",
  "date",
];

const reached = ({ concurrent, shared, responseKind }: History) => [
  concurrent ? "concurrent" : "sequential",
  shared ? "shared" : "distinct",
  responseKind,
];

const outcome = (
  { client, key, configured, call }: Settings,
  owner: string
) => {
  const policy = call ?? configured ?? key ?? client;

  if (policy === "callback") {
    return { calls: 1, reference: owner };
  }

  return { calls: 0, reference: policy ? "previous" : "incoming" };
};

const model = ({ first, second }: History) => [
  outcome(first, "A"),
  outcome(second, "B"),
];

const request = Effect.fnUntraced(function* request(
  settings: Settings,
  owner: string,
  incoming: readonly number[] | { id: number } | Date
) {
  let calls = 0;

  const callbackForClient = () => {
    calls += 1;

    return owner;
  };

  const policy = (value: Policy) =>
    value === "callback" ? callbackForClient : value;

  const client = yield* makeQueryClient();

  const rpc = yield* makeRpcTestClient(group, {
    read: () => Effect.succeed(incoming),
  });

  const { read } = createRpcQueryUtils(group, { client: rpc });

  const previous = client.setQueryData(
    read.queryKey(),
    structuredClone(incoming)
  );

  client.setDefaultOptions({
    queries: { structuralSharing: policy(settings.client) },
  });

  if (settings.key !== undefined) {
    client.setQueryDefaults(read.key(), {
      structuralSharing: policy(settings.key),
    });
  }

  const leaf =
    settings.configured === undefined
      ? read
      : configureUtils(read, {
          query: { structuralSharing: policy(settings.configured) },
        });

  const options = leaf.queryOptions(
    settings.call === undefined
      ? {}
      : { structuralSharing: policy(settings.call) }
  );

  return {
    run: async () => await client.query(options),
    read: () => {
      const data = client.getQueryData(options.queryKey);

      if (data === previous) {
        return { calls, reference: "previous" };
      }

      return { calls, reference: data === incoming ? "incoming" : data };
    },
  };
});

const driver = async (
  history: History,
  observe: (name: string, value: string | unknown[]) => void
) => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* fetchPair() {
        const data = { array: [1], object: { id: 1 }, date: new Date(0) }[
          history.responseKind
        ];

        const a = yield* request(history.first, "A", data);

        const b = yield* request(
          history.second,
          "B",
          history.shared ? data : structuredClone(data)
        );

        yield* Effect.promise(async () => {
          try {
            if (history.concurrent) {
              await Promise.all([a.run(), b.run()]);
            } else {
              await a.run();
              await b.run();
            }

            observe("caches", [a.read(), b.read()]);
          } catch (error) {
            observe("error", String(error));
          }
        });
      })
    )
  );
};

const limits =
  "Two successful buffered RPC fetches of equal records, arrays or dates. Cache identity is checked after both requests settle.";

const guide =
  "apps/docs/src/content/docs/guides/share-decoded-values.md, Turn it off";

const checks = (id: string, enumerated: History[], wrong: string[]) => ({
  id,
  model,
  driver,
  label,
  reached,
  histories: { enumerated, states },
  check: (
    _plan: History,
    trace: readonly Observation[],
    expected: ReturnType<typeof model>
  ) =>
    differs("caches", id, trace, [{ checkpoint: "caches", value: expected }]) ??
    pass,
  calibrations: [
    {
      name: "wrong cache references",
      law: id,
      history: { enumerated: 0 },
      corrupt: () => [
        {
          checkpoint: "caches",
          value: wrong.map((reference) => ({
            reference,
            calls: reference === "A" || reference === "B" ? 1 : 0,
          })),
        },
      ],
    },
  ],
});

const callback: Settings = { client: "callback" };

oracleProperty({
  ...checks("client-isolation", pairs(callback, callback), ["B", "A"]),
  owns: [
    "src/core/decoded-sharing.ts#markFetched",
    "src/core/decoded-sharing.ts#shareFetchedData",
  ],
  law: {
    statement:
      "For every pair of fetches each QueryClient uses its own callback.",
    authority:
      "tests/core/decoded-sharing.test.ts, never runs the sharing function of another QueryClient",
    limits,
  },
});

const disabled: Settings = { client: false };
const enabled: Settings = { client: true };

oracleProperty({
  ...checks(
    "disabled-sharing",
    [
      ...pairs(disabled, disabled),
      ...pairs(disabled, enabled),
      ...pairs(enabled, disabled),
    ],
    ["previous", "previous"]
  ),
  owns: ["src/core/decoded-sharing.ts#applySharingPolicy"],
  law: {
    statement:
      "For every fetch with sharing disabled the cache keeps the incoming reference.",
    authority: guide,
    limits,
  },
});

const overrides: Settings[] = [
  { client: true, key: false },
  { client: false, key: true, configured: false },
  { client: true, key: false, configured: true },
  { client: false, key: true },
  { client: false, configured: true },
  { client: true, configured: false },
  { client: false, configured: true, call: false },
  { client: true, configured: false, call: true },
  { client: false, call: "callback" },
  { client: "callback", call: false },
];

oracleProperty({
  ...checks(
    "policy-precedence",
    overrides.flatMap((settings) => pairs(settings, callback)),
    ["previous", "B"]
  ),
  owns: ["src/core/decoded-sharing.ts#withDecodedSharing"],
  law: {
    statement:
      "For every conflict the call overrides configureUtils, then key and client defaults.",
    authority: guide,
    limits,
  },
});

oracleProperty({
  id: "uncached-response",
  owns: ["src/core/decoded-sharing.ts#markFetched"],
  law: {
    statement:
      "For every successful read, queryFn returns the decoded value even without a cache entry. A client callback cannot replace a primitive.",
    authority:
      "tests/types/react-queries-contract.tsx, directResult, and Share Decoded Values, Turn it off",
    limits: "Direct object reads and primitive reads through QueryClient.",
  },
  histories: ["direct", "number", "string"],
  label: (kind) => kind,
  model: () => true,
  driver: async (kind, observe) => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* readResponse() {
          const response = { direct: { id: 1 }, number: 4, string: "name" }[
            kind
          ];

          const client = yield* makeQueryClient({
            defaultOptions: { queries: { structuralSharing: () => null } },
          });

          const rpc = yield* makeRpcTestClient(group, {
            read: () => Effect.succeed(response),
          });

          const options = createRpcQueryUtils(group, {
            client: rpc,
          }).read.queryOptions();

          const { queryKey } = options;
          yield* Effect.promise(async () => {
            try {
              if (kind === "direct") {
                const data = await options.queryFn({
                  client,
                  queryKey,
                  signal: new AbortController().signal,
                  meta: undefined,
                });

                observe("result", data === response);
              } else {
                await client.query(options);
                observe("result", client.getQueryData(queryKey) === response);
              }
            } catch (error) {
              observe("result", String(error));
            }
          });
        })
      )
    );
  },
  check: (_, trace, expected) =>
    differs("result", "uncached-response", trace, [
      { checkpoint: "result", value: expected },
    ]) ?? pass,
  calibrations: [
    {
      name: "lost response",
      law: "uncached-response",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "result", value: false }],
    },
  ],
});
