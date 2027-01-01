import { oracleProperty } from "@tanstack/oracles";
import * as Effect from "effect/Effect";

import { configureUtils, getDeclaredError } from "#effect-api-query";

import { makeMutationApp, rename } from "../fixtures/mutation-invalidation";
import {
  corruptObservation,
  effectChecks,
} from "../fixtures/oracle-checkpoints";

const choices = "mutation-result-invalidation";
const paths = ["observer", "refresh", "detached", "call"] as const;

const outcomes = [
  "return",
  "change",
  "short",
  "retry",
  "refuse",
  "twice",
  "declared",
] as const;

interface Execution {
  readonly path: (typeof paths)[number];
  readonly outcome: (typeof outcomes)[number];
}

const replacement = { id: 2, name: "New result" };
const unavailable = { ...rename, name: "taken" };

const requestCount = ({ path, outcome }: Execution) => {
  if (path === "call") {
    return 1;
  }

  return outcome === "short" || (outcome === "retry" && path === "detached")
    ? 0
    : 1;
};

const expectedChoice = ({ path, outcome }: Execution) => {
  const observed = path === "observer" || path === "refresh";
  const direct = path === "call";
  const retry = outcome === "retry" && observed;
  const input = outcome === "declared" ? unavailable : rename;
  const attempts = direct ? [] : [{ input, owner: observed }];

  if (retry) {
    attempts.push({ input, owner: true });
  }

  const results = {
    return: rename,
    change: replacement,
    short: replacement,
    refuse: "refused",
    retry: retry ? rename : "refused",
    twice: "repeated",
    declared: "name-taken",
  };

  const result = direct && outcome !== "declared" ? rename : results[outcome];
  const chooses = observed && (result === rename || result === replacement);
  const selected = result === replacement ? "second" : "first";
  const stale = chooses ? [selected, "audit"] : [];

  return {
    result,
    attempts,
    requests: requestCount({ path, outcome }),
    choices: chooses ? [{ input, data: result }] : [],
    seen: chooses ? [stale] : [],
    invalidated: path === "refresh" && chooses ? ["audit"] : stale,
  };
};

const observeChoice = Effect.fnUntraced(function* observeChoice({
  path,
  outcome,
}: Execution) {
  const {
    rpc,
    queryClient,
    invalidated,
    first,
    second,
    observeRename,
    requests,
  } = yield* makeMutationApp();

  const input = outcome === "declared" ? unavailable : rename;
  const refused = new Error("interceptor refused");
  const attempts: { input: typeof rename; owner: boolean }[] = [];
  const decisions: { data: typeof rename; input: typeof rename }[] = [];
  const seen: string[][] = [];

  const configured = configureUtils(rpc.users.rename, {
    mutation: {
      retry: outcome === "retry" ? 1 : 0,
      retryDelay: 0,
      interceptors: [
        async ({ input: variables, context, next: execute }) => {
          attempts.push({
            input: variables,
            owner: context?.client === queryClient,
          });

          if (outcome === "retry" && attempts.length === 1) {
            throw refused;
          }

          if (outcome === "short") {
            return replacement;
          }

          const original = await execute();

          if (outcome === "twice") {
            return await execute();
          }

          if (outcome === "refuse") {
            throw refused;
          }

          return outcome === "change" ? replacement : original;
        },
      ],
      invalidates: ({ input: variables, data }) => {
        decisions.push({ data, input: variables });

        return [
          { queryKey: data === replacement ? second : first, exact: true },
          ...(variables === input ? [rpc.audit] : []),
        ];
      },
    },
  });

  const result = yield* Effect.result(
    Effect.tryPromise(async () => {
      if (path === "call") {
        return await configured.call({ input });
      }

      if (path === "detached") {
        return await configured.mutationOptions().mutationFn(input);
      }

      return await observeRename(configured, {
        onSuccess: (data) => {
          seen.push(invalidated());

          if (path === "refresh") {
            queryClient.setQueryData(data.id === 1 ? first : second, data);
          }
        },
      }).mutate(input);
    })
  );

  const settled = () => {
    if (result._tag === "Success") {
      return result.success;
    }

    const error = result.failure.cause;

    if (error === refused) {
      return "refused";
    }

    if (error instanceof Error && error.message.includes("next only once")) {
      return "repeated";
    }

    return getDeclaredError(error) === "name-taken"
      ? "name-taken"
      : "unexpected";
  };

  return {
    result: settled(),
    attempts,
    requests: requests(),
    choices: decisions,
    seen,
    invalidated: invalidated(),
  };
});

oracleProperty({
  owns: [
    "src/core/mutation-invalidation.ts#isTargetFunction",
    "src/core/mutation-invalidation.ts#snapshotInvalidation",
    "src/core/mutation-invalidation.ts#invalidateTargets",
    "src/core/mutation-invalidation.ts#toFilters",
    "src/core/attempt.ts#mutationAttempt",
    "src/core/attempt.ts#once",
    "src/core/attempt.ts#intercept",
  ],
  law: {
    statement:
      "Choose invalidation targets once after the final interceptor succeeds, from its result and the original input. Only a native mutation has a QueryClient. Callback replacement preserves invalidation, and writing a result back marks that entry fresh.",
    authority: "ADRs 0027, 0032 and 0069 and the query defaults guide.",
    limits:
      "A real RPC mutation, a direct call or the detached mutation function. Change the result, return early, retry before writing, fail after writing, call next twice or let the service reject the name.",
  },
  histories: {
    enumerated: paths.flatMap((path) =>
      outcomes.map((outcome) => ({ path, outcome }))
    ),
    states: [...paths, ...outcomes],
  },
  label: ({ path, outcome }) => [path, outcome].join("-"),
  reached: ({ path, outcome }) => [path, outcome],
  ...effectChecks(choices, expectedChoice, observeChoice),
  calibrations: [
    corruptObservation(choices, "observer-change", {
      name: "used the result before interception",
      checkpoint: "choices",
      value: [{ input: rename, data: rename }],
    }),
    corruptObservation(choices, "observer-twice", {
      name: "repeated the underlying write",
      checkpoint: "requests",
      value: 2,
    }),
    corruptObservation(choices, "refresh-return", {
      name: "overwrote the fresh cache entry",
      checkpoint: "invalidated",
      value: ["first", "audit"],
    }),
  ],
});
