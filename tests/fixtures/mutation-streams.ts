import { noop, QueryObserver } from "@tanstack/query-core";
import type { QueryExecuteOptions, QueryKey } from "@tanstack/query-core";
import * as Effect from "effect/Effect";

import { configureUtils } from "#effect-api-query";
import type { InvalidationTarget } from "#effect-api-query";

import { captureFailure, nextTurn } from "./async";
import { makeMutationApp, rename } from "./mutation-invalidation";
import { waitForQueryState } from "./query-cache";
import { RefetchMode } from "./stream-publications";

export const views = ["live", ...RefetchMode.literals] as const;
export const subscriptions = ["observer", "inactive"] as const;

export const selections = [
  "branch",
  "live",
  "streamed",
  "all",
  "inactiveOnly",
  "none",
  "query",
] as const;

export interface StreamHistory {
  readonly view: (typeof views)[number];
  readonly subscription: (typeof subscriptions)[number];
  readonly selection: (typeof selections)[number];
}

export const expectedStream = ({
  view,
  subscription,
  selection,
}: StreamHistory) => {
  const active = subscription === "observer";
  const live = view === "live";

  const restarts = {
    branch: active,
    live: active && live,
    streamed: active && !live,
    all: true,
    inactiveOnly: !active,
    none: false,
    query: false,
  };

  const target =
    selection !== "query" && selection !== (live ? "streamed" : "live");

  const restart = restarts[selection];
  const first = { id: 1, name: "Ada" };
  const second = { id: 2, name: "Ada" };
  const firstData = live ? first : [first];

  const refetch = {
    live: second,
    reset: [second],
    append: [first, second],
    replace: [first],
  };

  const opened = restart ? 2 : 1;

  return {
    initial: firstData,
    result: rename,
    fetchStatus: "fetching",
    working: { opened, closed: opened - 1 },
    visible: restart ? refetch[view] : firstData,
    stale: target && (!restart || view === "replace"),
    released: { opened, closed: opened },
  };
};

export const observeStream = Effect.fnUntraced(function* observeStream({
  view,
  selection,
  subscription,
}: StreamHistory) {
  const { queryClient, rpc, mutate, connections } = yield* makeMutationApp();
  const { watch } = rpc.users;
  const filter = watch.queryFilter();

  const targets: Record<(typeof selections)[number], InvalidationTarget> = {
    branch: rpc.users,
    live: rpc.users.queryFilter({ view: "live" }),
    streamed: rpc.users.queryFilter({ view: "streamed" }),
    all: { ...filter, refetchType: "all" },
    inactiveOnly: { ...filter, refetchType: "inactive" },
    none: { ...filter, refetchType: "none" },
    query: rpc.users.queryFilter({ view: "query" }),
  };

  const configured = configureUtils(rpc.users.rename, {
    mutation: { invalidates: [targets[selection]] },
  });

  const open = <A, E, K extends QueryKey>(
    options: QueryExecuteOptions<A, E, A, A, K>
  ) => {
    if (subscription === "observer") {
      return {
        queryKey: options.queryKey,
        stop: Effect.sync(
          new QueryObserver(queryClient, options).subscribe(noop)
        ),
      };
    }

    const pending = captureFailure(queryClient.query(options));

    return {
      queryKey: options.queryKey,
      stop: Effect.promise(async () => {
        await pending;
      }),
    };
  };

  const trace = yield* Effect.scoped(
    Effect.gen(function* watchMutation() {
      const { queryKey } = yield* Effect.acquireRelease(
        Effect.sync(() =>
          view === "live"
            ? open(watch.liveOptions())
            : open(watch.streamedOptions({ maxChunks: 2, refetchMode: view }))
        ),
        ({ queryKey: key, stop }) =>
          Effect.promise(async () => {
            await queryClient.cancelQueries({ queryKey: key });
          }).pipe(Effect.andThen(stop))
      );

      const read = () => queryClient.getQueryData(queryKey);
      yield* waitForQueryState(queryClient, () => read() !== undefined).pipe(
        Effect.orDie
      );
      const initial = read();
      const result = yield* mutate(configured);
      const fetchStatus = queryClient.getQueryState(queryKey)?.fetchStatus;
      yield* nextTurn;

      return {
        initial,
        result,
        fetchStatus,
        working: connections(),
        visible: read(),
        stale: queryClient.getQueryState(queryKey)?.isInvalidated,
      };
    })
  );

  yield* nextTurn;

  return { ...trace, released: connections() };
});
