import { oracleProperty } from "@tanstack/oracles";
import { skipToken } from "@tanstack/query-core";
import type { QueryKey } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Stream from "effect/Stream";

import { EffectRpcQueryConfigError } from "#effect-api-query";
import { prepareInput } from "#effect-api-query/advanced";

import { captureThrown } from "../fixtures/async";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import { hashOverrides } from "../fixtures/query-cache";
import { makeRequestFixture } from "../fixtures/rpc-requests";

const requestOptions = <T>(via: History["via"], transport: T) =>
  via === "explicit" ? { rpcOptions: transport } : {};

const requests = "rpc-view-execution";
const views = ["query", "infinite", "live", "streamed"] as const;
const inputs = ["raw", "prepared", "skip"] as const;
const delivery = ["client", "explicit"] as const;

const histories = views.flatMap((view) =>
  inputs.flatMap((input) => delivery.map((via) => ({ view, input, via })))
);

type History = (typeof histories)[number];

const expected = ({ view, input, via }: History) => {
  const skipped = input === "skip";
  const stream = view === "streamed" || view === "live";

  const prefix = [
    'effect-api-query:v2:["requests"]',
    "rpc",
    stream ? "watch" : "read",
    null,
    view,
  ];

  const history = {
    maxChunks: null,
    refetchMode: "reset",
    publicationBatchSize: 2,
    publicationMaxWaitMs: 40,
  };

  const policy = {
    query: [],
    infinite: [],
    live: [{ coalesceMs: 20 }],
    streamed: [history],
  };

  const complete = [...prefix, { page: 1 }, ...policy[view]];
  const header = via === "client" ? "missing" : "pages";
  const page = via === "client" ? "undefined" : "pages";

  const data = {
    query: `${page}:1`,
    infinite: { pages: [`${page}:1`, `${page}:2`], pageParams: [1, 2] },
    live: header,
    streamed: [header],
  };

  const pages = view === "infinite" ? [1, 2] : [1];

  return {
    key: skipped ? prefix : complete,
    built: skipped ? null : complete,
    skipped,
    sharing: view !== "streamed",
    leaked: [],
    meta: { caller: true },
    requests: skipped ? [] : pages.map(() => true),
    payloads: skipped ? [] : pages.map((index) => ({ page: index })),
    result: skipped ? null : data[view],
  };
};

const unary = (
  input: History["input"],
  leaf: Effect.Success<ReturnType<typeof makeRequestFixture>>["utils"]["read"]
) => {
  const value = { page: 1 };

  return input === "prepared" ? prepareInput(leaf, value) : value;
};

const inspect = Effect.fnUntraced(function* inspect({
  view,
  input,
  via,
}: History) {
  const {
    utils: { read, watch },
    queryClient,
    requests: sent,
    payloads,
    rpcOptions,
    streamOptions,
  } = yield* makeRequestFixture();

  const skipped = input === "skip";

  const chosen =
    view === "query" || view === "infinite" ? rpcOptions : streamOptions;

  const options = { meta: { caller: true }, ...requestOptions(via, chosen) };

  const record = <Result>(
    built: QueryKey | null,
    output: {
      readonly queryKey: QueryKey;
      readonly queryFn?: unknown;
      readonly meta?: unknown;
      readonly structuralSharing?: unknown;
    },
    result: Result
  ) => ({
    key: output.queryKey,
    built,
    skipped: output.queryFn === skipToken,
    sharing: Predicate.isFunction(output.structuralSharing),
    leaked: Object.keys(output).filter((key) =>
      [
        "rpcOptions",
        "input",
        "coalesceMs",
        "maxChunks",
        "publicationBatchSize",
        "publicationMaxWaitMs",
      ].includes(key)
    ),
    meta: output.meta,
    requests: sent.map((request) => request === options.rpcOptions),
    payloads,
    result,
  });

  return yield* Effect.promise(async () => {
    if (view === "query") {
      const value = unary(input, read);

      const output = read.queryOptions({
        ...options,
        input: skipped ? skipToken : value,
      });

      return record(
        skipped ? null : read.queryKey({ input: value }),
        output,
        skipped ? null : await queryClient.query(output)
      );
    }

    if (view === "infinite") {
      const output = read.infiniteOptions({
        ...options,
        initialPageParam: 1,
        getNextPageParam: (_last, _pages, param) => param + 1,
        input: skipped ? skipToken : (page: number) => ({ page }),
      });

      return record(
        skipped ? null : read.infiniteKey({ input: unary(input, read) }),
        output,
        skipped
          ? null
          : await queryClient.infiniteQuery({ ...output, pages: 2 })
      );
    }

    const raw = { page: 1 };
    const value = input === "prepared" ? prepareInput(watch, raw) : raw;

    if (view === "live") {
      const live = { coalesceMs: 20 };

      const output = watch.liveOptions({
        ...options,
        ...live,
        input: skipped ? skipToken : value,
      });

      return record(
        skipped ? null : watch.liveKey({ ...live, input: value }),
        output,
        skipped ? null : await queryClient.query(output)
      );
    }

    const policy = {
      maxChunks: "unbounded",
      publicationBatchSize: 2,
      publicationMaxWaitMs: 40,
    } as const;

    const output = watch.streamedOptions({
      ...options,
      ...policy,
      input: skipped ? skipToken : value,
    });

    return record(
      skipped ? null : watch.streamedKey({ ...policy, input: value }),
      output,
      skipped ? null : await queryClient.query(output)
    );
  });
});

oracleProperty({
  owns: [
    "src/core/utility-tree.ts#buildOptions",
    "src/core/utility-tree.ts#createQueryBuilders",
    "src/core/utility-tree.ts#prepareQueryOptions",
    "src/core/utility-tree.ts#createKeyBuilder",
    "src/core/utility-tree.ts#infiniteOptions",
    "src/core/utility-tree.ts#createInfiniteBuilders",
    "src/core/utility-tree.ts#buffered",
    "src/core/utility-tree.ts#makeQuery",
    "src/core/utility-tree.ts#createView",
  ],
  law: {
    statement:
      "The view key, key builder and request agree on the first input. Query options keep caller metadata and consume transport and stream controls. Skipping leaves a view prefix, the original sentinel and normal sharing defaults. An explicit transport reaches every request, including the second page.",
    authority:
      "ADRs 0010, 0018, 0046, 0059 and the generated RPC builders reference on static request options.",
    limits:
      "RPC query and infinite pages plus coalesced live and batched streams. Use a raw or prepared key or skip the query. Infinite page mappers always return raw values. The client reports the supplied header in its result.",
  },
  histories: {
    enumerated: histories,
    states: [...views, ...inputs, ...delivery],
  },
  label: ({ view, input, via }) => [view, input, via].join("-"),
  reached: ({ view, input, via }) => [view, input, via],
  ...effectChecks(requests, expected, inspect),
  calibrations: [
    corruptObservation(requests, "infinite-prepared-explicit", {
      name: "lost headers on the second page",
      checkpoint: "requests",
      value: [true, false],
    }),
    corruptObservation(requests, "live-skip-client", {
      name: "returned a runnable skipped view",
      checkpoint: "skipped",
      value: false,
    }),
    corruptObservation(requests, "streamed-raw-client", {
      name: "leaked a stream policy",
      checkpoint: "leaked",
      value: ["maxChunks"],
    }),
  ],
});

const direct = "rpc-direct-requests";

const actions = [
  "call",
  "effect",
  "toStream",
  "mutation",
  "inputless",
  "ping",
  "pulse",
] as const;

const calls = actions.flatMap((action) =>
  delivery.map((via) => ({ action, via }))
);

type Direct = (typeof calls)[number];

const invoke = Effect.fnUntraced(function* invoke({ action, via }: Direct) {
  const {
    utils: { ping, pulse, read, watch },
    requests: sent,
    rpcOptions,
    streamOptions,
    queryClient,
  } = yield* makeRequestFixture();

  const given =
    action === "toStream" || action === "pulse" ? streamOptions : rpcOptions;

  const options = requestOptions(via, given);
  const input = { page: 3 };
  const args = { input, ...options };

  const mutation = read.mutationOptions(options);

  const perform = {
    ping: () =>
      Effect.promise(
        async () => await (via === "client" ? ping.call() : ping.call(options))
      ),
    pulse: () =>
      Stream.runCollect(
        via === "client" ? pulse.toStream() : pulse.toStream(options)
      ),
    call: () => Effect.promise(async () => await read.call(args)),
    effect: () => read.effect(args),
    toStream: () => Stream.runCollect(watch.toStream(args)),
    mutation: () =>
      Effect.promise(async () => await mutation.mutationFn(input)),
    inputless: () =>
      Effect.promise(
        async () =>
          await queryClient.infiniteQuery(
            ping.infiniteOptions({
              ...options,
              initialPageParam: 0,
              getNextPageParam: () => null,
            })
          )
      ),
  };

  const result = yield* perform[action]();

  return {
    result,
    mutationKey: action === "mutation" ? mutation.mutationKey : null,
    requests: sent.map((request) => request === options.rpcOptions),
  };
});

oracleProperty({
  owns: [
    "src/core/utility-tree.ts#createBufferedBuilders",
    "src/core/utility-tree.ts#directPreparer",
    "src/core/utility-tree.ts#infiniteOptions",
    "src/core/utility-tree.ts#bindDirectEffect",
    "src/core/utility-tree.ts#call",
    "src/core/utility-tree.ts#toStream",
    "src/core/utility-tree.ts#mutationOptions",
  ],
  law: {
    statement:
      "Direct calls, native Effects, streams, mutation functions and inputless infinite pages pass the chosen request options to the client exactly once. The mutation key stays tied to the leaf regardless of transport.",
    authority: "ADR 0050 and the RPC request options reference.",
    limits:
      "A single request succeeds per operation. Check the exact options object at the client boundary and the delivered header in the response.",
  },
  histories: { enumerated: calls, states: [...actions, ...delivery] },
  label: ({ action, via }) => [action, via].join("-"),
  reached: ({ action, via }) => [action, via],
  ...effectChecks(
    direct,
    ({ action, via }: Direct) => {
      const value = via === "client" ? "undefined:3" : "pages:3";

      return {
        result: {
          ping: "pong",
          pulse: ["tick"],
          call: value,
          effect: value,
          toStream: [via === "client" ? "missing" : "pages"],
          mutation: value,
          inputless: { pageParams: [0], pages: ["pong"] },
        }[action],
        mutationKey:
          action === "mutation"
            ? [
                'effect-api-query:v2:["requests"]',
                "rpc",
                "read",
                null,
                "mutation",
              ]
            : null,
        requests: [true],
      };
    },
    invoke
  ),
  calibrations: [
    corruptObservation(direct, "effect-explicit", {
      name: "dropped direct request options",
      checkpoint: "requests",
      value: [false],
    }),
  ],
});

const invalid = "rpc-builder-arguments";

const badArguments = new Map<string, unknown>([
  ["missing", undefined],
  ["null", null],
  ["scalar", "text"],
  ["array", []],
]);

const badKeys = [...badArguments.keys()];
const invalidKeys = badKeys.map((name) => ({ name, kind: "key" as const }));

const invalidOptions = badKeys.flatMap((name) =>
  name === "missing" ? [] : [{ name, kind: "query" as const }]
);

const controls = [
  ...invalidKeys,
  ...invalidOptions,
  { name: "mapper", kind: "infinite" } as const,
  ...hashOverrides.flatMap(({ name }) => views.map((kind) => ({ name, kind }))),
];

type Control = (typeof controls)[number];

const overrides = new Map<string, (typeof hashOverrides)[number]>(
  hashOverrides.map((item) => [item.name, item])
);

const invalidCall = Effect.fnUntraced(function* invalidCall({
  name,
  kind,
}: Control) {
  const {
    utils: { read, watch },
    requests: sent,
  } = yield* makeRequestFixture();

  const arg = { value: { input: { page: 0 } } };
  const override = overrides.get(name);

  if (override !== undefined) {
    Reflect.set(arg.value, override.field, override.value);
  } else if (name !== "mapper") {
    Reflect.set(arg, "value", badArguments.get(name));
  }

  const infinite = {
    ...arg.value,
    input: (page: number) => ({ page }),
    initialPageParam: 0,
    getNextPageParam: () => null,
  };

  if (name === "mapper") {
    Reflect.set(infinite, "input", arg.value.input);
  }

  const build = {
    key: () => read.queryKey(arg.value),
    query: () => read.queryOptions(arg.value),
    infinite: () => read.infiniteOptions(infinite),
    live: () => watch.liveOptions(arg.value),
    streamed: () => watch.streamedOptions({ ...arg.value, maxChunks: 3 }),
  }[kind];

  if (override !== undefined) {
    const error = captureThrown(EffectRpcQueryConfigError, build);

    return {
      diagnostic: error.code,
      field: error.message.includes(override.field),
      calls: sent.length,
    };
  }

  const error = captureThrown(TypeError, build);

  return { diagnostic: error.message, calls: sent.length };
});

oracleProperty({
  owns: [
    "src/core/utility-tree.ts#prepareQueryOptions",
    "src/core/utility-tree.ts#createKeyBuilder",
    "src/core/utility-tree.ts#infiniteOptions",
  ],
  law: {
    statement:
      "Reject non-object arguments, missing input-bearing key arguments and non-callable page mappers at construction. A per-call hash override must identify the offending field even when its value is undefined. Never contact the client.",
    authority:
      "ADRs 0018 and 0046 and the generated RPC builders reference on UnsupportedQueryHash.",
    limits:
      "A JavaScript caller supplies missing, scalar, array or null arguments and both per-query hash fields on four views.",
  },
  histories: {
    enumerated: controls,
    states: [...views, "key", "mapper", ...badKeys, ...overrides.keys()],
  },
  label: ({ kind, name }) => [kind, name].join("-"),
  reached: ({ kind, name }) => [kind, name],
  ...effectChecks(
    invalid,
    ({ kind, name }: Control) => {
      if (overrides.has(name)) {
        return { diagnostic: "UnsupportedQueryHash", field: true, calls: 0 };
      }

      const message =
        kind === "key"
          ? "Query key options must be an object"
          : "Query options must be an object";

      return {
        diagnostic:
          name === "mapper"
            ? "Infinite query input must be a page input function"
            : message,
        calls: 0,
      };
    },
    invalidCall
  ),
  calibrations: [
    corruptObservation(invalid, "query-undefined-hash", {
      name: "silently accepted an undefined hash",
      checkpoint: "diagnostic",
      value: "ok",
    }),
    corruptObservation(invalid, "key-missing", {
      name: "called the client before validation",
      checkpoint: "calls",
      value: 1,
    }),
  ],
});
