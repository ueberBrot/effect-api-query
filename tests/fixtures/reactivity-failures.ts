import * as Effect from "effect/Effect";

import type { ReactivityInvalidationOptions } from "#effect-api-query/advanced";

import { makeReactivityTest } from "./reactivity";

export const faults = [
  "inactive",
  "retired",
  "guard",
  "binding",
  "predicate",
] as const;

export const reporters = ["absent", "return", "throw", "reject"] as const;

export interface InvalidationFailure {
  readonly fault: (typeof faults)[number];
  readonly reporter: (typeof reporters)[number];
}

export const expectedFailure = ({ fault, reporter }: InvalidationFailure) => ({
  first: false,
  reported:
    reporter === "absent" || fault === "inactive" || fault === "retired"
      ? []
      : [true],
  recovered: true,
});

export const observeFailure = Effect.fnUntraced(function* observeFailure({
  fault,
  reporter,
}: InvalidationFailure) {
  const { queryClient, reactivity, bind } = yield* makeReactivityTest();
  const queryKey = ["user"];
  const problem = new Error("invalidation failed");
  const reporting = new Error("reporting failed");
  const reported: boolean[] = [];
  queryClient.setQueryData(queryKey, 1);
  let enqueuing = true;
  let retry = false;

  const filter = {
    queryKey,
    refetchType: "none" as const,
    predicate: () => {
      if (!retry && fault === "predicate") {
        throw problem;
      }

      return true;
    },
  };

  const report: NonNullable<ReactivityInvalidationOptions["onError"]> = (
    error
  ) => {
    reported.push(error === problem);

    if (reporter === "throw") {
      throw reporting;
    }
  };

  const reject = async (...args: Parameters<typeof report>) => {
    report(...args);
    await Promise.reject(reporting);
  };

  const bridge = yield* bind(
    [
      {
        keys: ["users:1"],
        get filter() {
          if (!retry && fault === "binding") {
            throw problem;
          }

          return filter;
        },
      },
    ],
    {
      isActive: () => {
        if (retry) {
          return true;
        }

        if (enqueuing) {
          return fault !== "inactive";
        }

        if (fault === "guard") {
          throw problem;
        }

        return fault !== "retired";
      },
      ...(reporter !== "absent" && {
        onError: reporter === "reject" ? reject : report,
      }),
    }
  );

  const invalidated = () => queryClient.getQueryState(queryKey)?.isInvalidated;
  reactivity.invalidateUnsafe(["users:1"]);
  enqueuing = false;
  yield* bridge.flush;
  const first = invalidated();
  queryClient.setQueryData(queryKey, 1);
  retry = true;
  reactivity.invalidateUnsafe(["users:1"]);
  yield* bridge.flush;

  return { first, reported, recovered: invalidated() };
});
