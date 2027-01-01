import { oracleProperty } from "@tanstack/oracles";
import {
  InfiniteQueryObserver,
  MutationObserver,
  skipToken,
} from "@tanstack/query-core";
import type { QueryKey } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { configureUtils, createRpcQueryUtils } from "#effect-api-query";
import { prepareInput } from "#effect-api-query/advanced";

import { captureThrown } from "../fixtures/async";
import {
  group,
  makeUnusedRpcClient,
  looseContract,
  makeRpcTestClient,
  recordRpcClient,
} from "../fixtures/effect-rpc";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";
import { makeQueryClient } from "../fixtures/query-cache";

const describesInput = (error: Error) =>
  /prepar|skipToken/iu.test(error.message);

const admission = "prepared-input-admission";
const sources = ["raw", "copy", "own", "other", "foreign", "skip"] as const;

const routes = [
  "prepare",
  "key",
  "query",
  "call",
  "effect",
  "stream",
  "observer",
  "detached",
  "first",
  "second",
] as const;

const histories = routes.flatMap((route) =>
  sources.map((source) => ({ route, source }))
);

type History = (typeof histories)[number];

const expected = ({ route, source }: History) => {
  const raw = source === "raw" || source === "copy";

  const read =
    route === "key" ||
    route === "query" ||
    route === "call" ||
    route === "effect" ||
    route === "stream";

  const allowed = raw || (source === "own" && read);
  const paused = source === "skip" && route === "query";
  const write = route === "observer" || route === "detached";
  const request = route !== "key" && route !== "prepare";
  const calls = Number(route === "second") + Number(allowed && request);

  const active = allowed ? "accepted" : "rejected";

  return {
    outcome: paused ? "skipped" : active,
    requests: calls,
    payload: true,
    opaque: true,
    intercepted: Number(write && allowed),
    invalidations: Number(route === "observer" && allowed),
    encodings:
      route === "second" ||
      (raw && ["prepare", "key", "query", "first"].includes(route))
        ? 1
        : 0,
  };
};

const observe = Effect.fnUntraced(function* observe({
  route,
  source,
}: History) {
  const queryClient = yield* makeQueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  const ready = yield* makeRpcTestClient(looseContract, {
    read: () => Effect.succeed("done"),
    watch: () => Stream.succeed("done"),
  });

  const { client, payloads: requests } = recordRpcClient(ready);

  let encodings = 0;

  const make = () =>
    createRpcQueryUtils(looseContract, {
      client,
      keyEncoders: {
        read: () => {
          encodings += 1;

          return "entry";
        },
      },
    });

  const tree = make();
  const streaming = route === "stream";
  const raw = "payload";

  const prepare = (from: typeof tree, stream: boolean) =>
    stream ? prepareInput(from.watch, raw) : prepareInput(from.read, raw);

  const own = prepare(tree, streaming);

  let intercepted = 0;
  let invalidations = 0;

  const read = configureUtils(tree.read, {
    mutation: {
      interceptors: [
        async ({ next }) => {
          intercepted += 1;

          return await next();
        },
      ],
      invalidates: () => {
        invalidations += 1;

        return [];
      },
    },
  });

  const copy = { ...own };

  const input = {
    own,
    copy,
    raw,
    skip: skipToken,
    other: prepare(tree, !streaming),
    foreign: prepare(make(), streaming),
  }[source];

  encodings = 0;

  const page = async () => {
    const options = read.infiniteOptions({
      initialPageParam: 0,
      input: (index: number) =>
        route === "second" && index === 0 ? raw : input,
      getNextPageParam: () => 1,
    });

    const observer = new InfiniteQueryObserver(queryClient, options);
    await observer.refetch({ throwOnError: true });

    if (route === "second") {
      await observer.fetchNextPage({ throwOnError: true });
    }
  };

  const run = Effect.gen(function* run() {
    if (route === "stream") {
      yield* Stream.runDrain(tree.watch.toStream({ input }));
    } else if (route === "effect") {
      yield* read.effect({ input });
    } else if (route === "query") {
      const options = read.queryOptions({ input });

      if (options.queryFn === skipToken) {
        return "skipped";
      }

      yield* Effect.promise(async () => await queryClient.query(options));
    } else {
      const use = {
        prepare: () => prepareInput(read, input),
        key: () => read.queryKey({ input }),
        call: async () => await read.call({ input }),
        detached: async () => await read.mutationOptions().mutationFn(input),
        observer: async () =>
          await new MutationObserver(
            queryClient,
            read.mutationOptions()
          ).mutate(input),
        first: page,
        second: page,
      };

      yield* Effect.promise(async () => {
        await use[route]();
      });
    }

    return "accepted";
  });

  const outcome = yield* run.pipe(
    Effect.catchDefect((error) =>
      error instanceof TypeError && describesInput(error)
        ? Effect.succeed("rejected")
        : Effect.die(error)
    )
  );

  return {
    outcome,
    requests: requests.length,
    payload: requests.every((value) => value === raw || value === copy),
    opaque:
      Object.isFrozen(own) &&
      Object.isFrozen(own["~effect-api-query/PreparedInput"]) &&
      Object.keys(own["~effect-api-query/PreparedInput"]).length === 0,
    intercepted,
    invalidations,
    encodings,
  };
});

oracleProperty({
  owns: [
    "src/core/prepared-input.ts#lookupInput",
    "src/core/prepared-input.ts#assertRawInput",
    "src/core/prepared-input.ts#prepareInput",
    "src/core/prepared-input.ts#readPreparedInput",
    "src/core/prepared-input.ts#registerInputOwner",
    "src/core/prepared-input.ts#registerPreparedInput",
    "src/core/prepared-input.ts#resolveInput",
    "src/core/attempt.ts#mutationAttempt",
    "src/core/utility-tree.ts#directPreparer",
    "src/core/utility-tree.ts#pageInputFor",
  ],
  law: {
    statement:
      "Only the issuing leaf and configured copies can reuse a handle for keys, reads and direct execution. Mutation variables, fresh preparation and page mappers take raw values. Only an options input can pause a request. Reject invalid values before execution, mutation interception or invalidation. The frozen handle exposes no payload. A copy without the original identity remains application data.",
    authority:
      "ADRs 0010, 0031, 0046, 0050 and 0069, the conditional queries guide and the prepared input reference.",
    limits:
      "An RPC accepting unknown payloads. Issue a handle before configuring the read leaf. Use that handle, a sibling, another tree, plain data, a lookalike and skipToken. Observe the client boundary, key encoder, mutation function and second page. Native onMutate precedes the generated function and is outside this check.",
  },
  histories: { enumerated: histories, states: [...sources, ...routes] },
  label: ({ route, source }) => [route, source].join("-"),
  reached: ({ route, source }) => [route, source],
  ...effectChecks(admission, expected, observe),
  calibrations: [
    corruptObservation(admission, "observer-foreign", {
      name: "sent a foreign token to a write",
      checkpoint: "requests",
      value: 1,
    }),
    corruptObservation(admission, "query-own", {
      name: "encoded a prepared key twice",
      checkpoint: "encodings",
      value: 1,
    }),
    corruptObservation(admission, "second-skip", {
      name: "sent skipToken as the next input",
      checkpoint: "requests",
      value: 2,
    }),
    corruptObservation(admission, "stream-own", {
      name: "passed an opaque token to the client",
      checkpoint: "payload",
      value: false,
    }),
  ],
});

const inputless = "inputless-token-rejection";
const builders = ["key", "query", "infinite", "prepare"] as const;
const controls = ["absent", "foreign", "skip"] as const;

const cases = builders.flatMap((builder) =>
  (builder === "prepare" ? (["absent"] as const) : controls).map((control) => ({
    builder,
    control,
  }))
);

type Inputless = (typeof cases)[number];

const stable = (left: QueryKey, right: QueryKey, view: string) =>
  left === right &&
  Object.isFrozen(left) &&
  left.at(-1) === view &&
  left.at(-2) === null;

const emptyKey = ({ builder, control }: Inputless) =>
  Effect.sync(() => {
    const {
      events: { watch },
      health: { ping },
      users: { get },
    } = createRpcQueryUtils(group, { client: makeUnusedRpcClient(group) });

    const options = {};

    if (control !== "absent") {
      Reflect.set(
        options,
        "input",
        control === "skip" ? skipToken : prepareInput(get, { id: 1 })
      );
    }

    const invoke = {
      query: () =>
        stable(
          ping.queryOptions({ ...options }).queryKey,
          ping.queryKey(),
          "query"
        ),
      infinite: () =>
        stable(
          ping.infiniteOptions({
            ...options,
            initialPageParam: 0,
            getNextPageParam: () => null,
          }).queryKey,
          ping.infiniteKey(),
          "infinite"
        ),
      key: () =>
        stable(
          watch.liveKey({ ...options }),
          watch.liveOptions().queryKey,
          "live"
        ),
      prepare: () => prepareInput(ping, undefined),
    }[builder];

    if (builder === "prepare" || control !== "absent") {
      const error = captureThrown(TypeError, invoke);

      return {
        outcome: describesInput(error) ? "rejected" : error.message,
      };
    }

    return { outcome: invoke() === true ? "reused" : "different" };
  });

oracleProperty({
  owns: [
    "src/core/prepared-input.ts#prepareInput",
    "src/core/prepared-input.ts#registerInputOwner",
    "src/core/prepared-input.ts#resolveInput",
    "src/core/key-layout.ts#entryKey",
    "src/core/utility-tree.ts#buildOptions",
    "src/core/utility-tree.ts#createKeyBuilder",
    "src/core/utility-tree.ts#infiniteOptions",
  ],
  law: {
    statement:
      "An inputless operation has no owner for prepared input. Without input or a policy it reuses the same frozen key in keys and options. Its builders cannot consume a foreign token or pause with skipToken.",
    authority:
      "ADRs 0010, 0031 and 0046 and the conditional queries guide on inputless operations.",
    limits:
      "Inputless RPC query, infinite options and live key with no coalescing, including JavaScript callers that supply a control value.",
  },
  histories: { enumerated: cases, states: [...builders, ...controls] },
  label: ({ builder, control }) => [builder, control].join("-"),
  reached: ({ builder, control }) => [builder, control],
  ...effectChecks(
    inputless,
    ({ builder, control }: Inputless) => ({
      outcome:
        builder === "prepare" || control !== "absent" ? "rejected" : "reused",
    }),
    emptyKey
  ),
  calibrations: [
    corruptObservation(inputless, "query-absent", {
      name: "rebuilt an inputless key",
      checkpoint: "outcome",
      value: "different",
    }),
    corruptObservation(inputless, "infinite-skip", {
      name: "ignored an unsupported sentinel",
      checkpoint: "outcome",
      value: "reused",
    }),
  ],
});
