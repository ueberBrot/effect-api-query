import { CancelledError, noop } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { fetchStreamSnapshot } from "#effect-api-query/advanced";

import { captureFailure, gate } from "./async";
import { makeWatchUtils } from "./effect-rpc";
import { makeQueryClient } from "./query-cache";
import { onQueryResult } from "./snapshot-refetch";
import { recordPublications, StreamSize } from "./stream-publications";
import { makeStreamRun } from "./stream-run";

export const SnapshotRollback = Schema.Struct({
  entry: Schema.Literals(["empty", "initial", "cached", "shared"]),
  stop: Schema.Literals(["before", "publication", "idle", "automatic"]),
  updates: StreamSize,
  previous: Schema.Int,
  incoming: Schema.Int,
});

export const expectedRollback = ({
  entry,
  stop,
  updates,
  previous,
  incoming,
}: typeof SnapshotRollback.Type) => {
  const prior = entry === "empty" ? undefined : [previous];
  const count = entry === "cached" || entry === "shared" ? updates : 0;
  const value = entry === "shared" ? [previous] : [incoming];
  const rollback = stop === "before";

  return {
    start: entry === "initial" ? prior : undefined,
    result: rollback ? "cancelled" : value,
    publications: rollback ? [] : [value],
    data: rollback ? prior : value,
    updates: rollback ? count : 1,
    invalidated: rollback && count > 0,
    requestAborted: stop === "idle",
    idle: true,
  };
};

export const observeRollback = Effect.fnUntraced(function* observeRollback({
  entry,
  stop,
  updates,
  previous,
  incoming,
}: typeof SnapshotRollback.Type) {
  let start: readonly number[] | undefined;

  const source: Stream.Stream<number> = Stream.suspend(() => {
    start = client.getQueryData(options.queryKey);

    if (stop === "before") {
      void client.cancelQueries();
    }

    return Stream.make(entry === "shared" ? previous : incoming, previous);
  });

  const { client, watch } = yield* makeStreamRun(source);
  const prior = [previous];

  const options = watch.streamedOptions({
    maxChunks: 1,
    refetchMode: "reset",
    retry: false,
    ...(entry === "initial" && { initialData: prior }),
    ...(entry === "shared" && { structuralSharing: () => prior }),
  });

  const { queryKey } = options;

  if (entry === "cached" || entry === "shared") {
    for (let index = 0; index < updates; index += 1) {
      client.setQueryData(queryKey, prior);
    }
  }

  return yield* Effect.promise(async () => {
    const controller = new AbortController();

    const recording = recordPublications(client, () => {
      if (stop === "publication") {
        void client.cancelQueries({ queryKey });
      }
    });

    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (
        stop === "idle" &&
        event.type === "updated" &&
        event.action.type === "setState" &&
        event.query.state.fetchStatus === "idle"
      ) {
        controller.abort();
      }
    });

    try {
      const value = await captureFailure(
        fetchStreamSnapshot(client, options, { signal: controller.signal })
      );

      const state = client.getQueryState(queryKey);

      return {
        start,
        result: value instanceof CancelledError ? "cancelled" : value,
        publications: recording.publications,
        data: state?.data,
        updates: state?.dataUpdateCount,
        invalidated: state?.isInvalidated,
        requestAborted: controller.signal.aborted,
        idle: state?.fetchStatus === "idle",
      };
    } finally {
      unsubscribe();
      recording.stop();
    }
  });
});

export const snapshotPredecessors = ["success", "failure"] as const;

export const observeNestedSnapshot = Effect.fnUntraced(
  function* observeNestedSnapshot(
    first: (typeof snapshotPredecessors)[number]
  ) {
    const client = yield* makeQueryClient();
    const release = gate();
    let runs = 0;

    const rpc = yield* makeWatchUtils(
      () =>
        Stream.suspend(() => {
          runs += 1;

          if (runs === 1) {
            return first === "success"
              ? Stream.make(1)
              : Stream.die(new Error("stream failed"));
          }

          return Stream.unwrap(
            Effect.promise(async () => {
              await release.promise;

              return Stream.make(2).pipe(Stream.concat(Stream.never));
            })
          );
        }),
      ["nested-snapshot"]
    );

    const options = rpc.watch.liveOptions({ retry: false });
    let snapshot: Promise<unknown> | undefined;

    const stop = onQueryResult(client.getQueryCache(), () => {
      if (client.isFetching() === 0) {
        snapshot ??= captureFailure(fetchStreamSnapshot(client, options));
      }
    });

    try {
      return yield* Effect.promise(async () => {
        await client.query(options).catch(noop);
        const waiting = client.isFetching();
        release.open();
        const result = await snapshot;

        return {
          waiting,
          result,
          runs,
          cached: client.getQueryData(options.queryKey),
          idle: client.isFetching() === 0,
        };
      });
    } finally {
      release.open();
      stop();
    }
  }
);
