import type { InvalidateQueryFilters } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { nextTurn } from "./async";
import { holdRefetch } from "./query-cache";
import { makeReactivityTest, startFlush } from "./reactivity";

export const Selection = Schema.Literals([
  "prefix",
  "predicate",
  "filters",
  "bindings",
]);

export const Errors = Schema.Literals([
  "inherit",
  "enable",
  "disable",
  "silent",
]);

export const Last = Schema.Literals(["success", "failure", "close"]);

const Refetches = Schema.Struct({
  selection: Selection,
  errors: Errors,
  last: Last,
});

export const expectedRefetches = ({
  selection,
  errors,
  last,
}: typeof Refetches.Type) => {
  const report = errors === "inherit" || errors === "enable";
  const distinct = selection === "filters" || selection === "bindings";
  const first = report ? ["first"] : [];

  return {
    started: ["fetching", "fetching"],
    early: { waiters: [false, false], failures: first, fetching: 1 },
    late: {
      waiters: [true, true],
      failures:
        report && distinct && last === "failure" ? ["first", "last"] : first,
      fetching: 0,
    },
    data: [1, last === "failure" ? 1 : 2],
    unrelated: 1,
    predicates: selection === "predicate" ? 6 : 0,
  };
};

export const observeRefetches = Effect.fnUntraced(function* observeRefetches({
  selection,
  errors,
  last,
}: typeof Refetches.Type) {
  const { bind, queryClient, reactivity, close } = yield* makeReactivityTest();
  const first = holdRefetch(queryClient, ["users", 1]);
  const sibling = holdRefetch(queryClient, ["users", 2]);
  const unrelated = holdRefetch(queryClient, ["other"]);
  const queries = [first, sibling];
  const failed = new Error("first failed");
  const rejected = new Error("last failed");
  const failures: string[] = [];
  let predicates = 0;

  const whole: InvalidateQueryFilters =
    selection === "predicate"
      ? {
          refetchType: "all",
          predicate: (query) => {
            predicates += 1;

            return query.queryKey[0] === "users";
          },
        }
      : { queryKey: ["users"], refetchType: "all" };

  const filters = queries.map(({ queryKey }) => ({
    queryKey,
    refetchType: "all" as const,
  }));

  const binding = selection === "filters" ? filters : whole;
  const bindings = selection === "bindings" ? filters : [binding];

  const bridge = yield* bind(
    bindings.map((filter) => ({
      keys: ["users:1"],
      filter,
      ...((errors === "enable" || errors === "disable") && {
        options: { throwOnError: errors === "enable" },
      }),
    })),
    {
      invalidateOptions: {
        throwOnError: errors === "inherit" || errors === "disable",
      },
      onError: (error) => {
        const source = error === rejected ? "last" : "other";
        failures.push(error === failed ? "first" : source);
      },
    }
  );

  const outside = queryClient.refetchQueries({ queryKey: unrelated.queryKey });
  reactivity.invalidateUnsafe(["users:1"]);
  const queued = yield* startFlush(bridge.flush);
  yield* nextTurn;

  const started = queries.map(
    ({ queryKey }) => queryClient.getQueryState(queryKey)?.fetchStatus
  );

  yield* first.fail(failed);
  yield* nextTurn;

  if (last === "close") {
    yield* close;
  }

  const later = yield* startFlush(bridge.flush);

  const status = () => ({
    waiters: [queued, later].map((fiber) => fiber.pollUnsafe() !== undefined),
    failures: [...failures],
    fetching: queryClient.isFetching({ queryKey: ["users"] }),
  });

  const early = status();
  yield* last === "failure" ? sibling.fail(rejected) : sibling.finish;
  yield* nextTurn;
  const late = status();

  const result = {
    started,
    early,
    late,
    data: queries.map(({ queryKey }) =>
      queryClient.getQueryData<number>(queryKey)
    ),
    unrelated: queryClient.isFetching({ queryKey: unrelated.queryKey }),
    predicates,
  };

  yield* unrelated.finish;
  yield* Effect.promise(async () => {
    await outside;
  });
  yield* bridge.flush;

  return result;
});
