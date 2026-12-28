import { expect, it } from "@effect/vitest";
import { QueryClient, QueryObserver } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { makeWatchUtils } from "../fixtures/effect-rpc";
import { waitForQueryState } from "../fixtures/query-cache";

it.live("keeps a remounted live view disconnected within staleTime", () =>
  Effect.gen(function* liveStale() {
    let connections = 0;

    const { watch } = yield* makeWatchUtils(() => {
      connections += 1;

      return Stream.succeed(connections).pipe(Stream.concat(Stream.never));
    }, ["stale-time"]);

    const options = watch.liveOptions({ staleTime: 60_000 });

    const queryClient = new QueryClient();
    const observer = new QueryObserver(queryClient, options);
    const unmount = observer.subscribe(() => {});

    yield* waitForQueryState(
      queryClient,
      () => observer.getCurrentResult().data === 1
    );
    unmount();
    yield* waitForQueryState(
      queryClient,
      () => queryClient.getQueryState(options.queryKey)?.fetchStatus === "idle"
    );

    const unmountAgain = observer.subscribe(() => {});

    try {
      expect({
        connections,
        fetchStatus: observer.getCurrentResult().fetchStatus,
        data: observer.getCurrentResult().data,
      }).toStrictEqual({ connections: 1, fetchStatus: "idle", data: 1 });
    } finally {
      unmountAgain();
      queryClient.clear();
    }
  })
);
