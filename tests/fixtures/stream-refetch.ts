import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { EffectRpcQueryError } from "#effect-api-query";

import { RefetchMode, StreamSize } from "./stream-publications";
import { makeStreamRun } from "./stream-run";

export const RefetchCase = Schema.Struct({
  refetchMode: RefetchMode,
  previous: Schema.Int,
  incoming: Schema.Int,
  updates: StreamSize,
  broadcast: Schema.Boolean,
});

const meta = { fetchMore: { direction: "forward" } } as const;

export const expectedRefetch = ({
  refetchMode,
  previous,
  incoming,
  updates,
  broadcast,
}: typeof RefetchCase.Type) => {
  const reset = refetchMode === "reset";

  return {
    before: {
      data: reset ? undefined : [previous],
      dataUpdateCount: reset ? 0 : updates,
      dataUpdatedAt: reset ? 0 : 37,
      error: reset ? null : "EffectRpcQueryError",
      errorUpdateCount: reset ? 0 : updates,
      errorUpdatedAt: reset ? 0 : 43,
      fetchFailureCount: 0,
      fetchFailureReason: null,
      fetchMeta: reset ? null : meta,
      fetchStatus: broadcast && !reset ? "idle" : "fetching",
      isInvalidated: !reset,
      status: reset ? "pending" : "error",
    },
    outcome: refetchMode === "append" ? [previous, incoming] : [incoming],
  };
};

export const observeRefetch = Effect.fnUntraced(function* observeRefetch({
  refetchMode,
  previous,
  incoming,
  updates,
  broadcast,
}: typeof RefetchCase.Type) {
  let before: ReturnType<typeof snapshot> | undefined;

  const source: Stream.Stream<number> = Stream.suspend(() => {
    before = snapshot();

    return Stream.succeed(incoming);
  });

  const { client, watch } = yield* makeStreamRun(source);

  const options = watch.streamedOptions({
    maxChunks: 2,
    refetchMode,
    retry: false,
    structuralSharing: false,
  });

  const cache = client.getQueryCache();
  client.setQueryData(options.queryKey, [previous], { updatedAt: 37 });
  const entry = cache.build(client, options);

  const snapshot = () => {
    const { error, ...state } = entry.state;

    return { ...state, error: error?._tag ?? null };
  };

  entry.setState({
    dataUpdateCount: updates,
    error: new EffectRpcQueryError("watch", "streamed", Cause.die("offline")),
    errorUpdateCount: updates,
    errorUpdatedAt: 43,
    isInvalidated: true,
    status: "error",
  });

  const stop = cache.subscribe((event) => {
    if (
      broadcast &&
      event.type === "updated" &&
      event.action.type === "fetch"
    ) {
      entry.setState({ fetchStatus: "idle" });
    }
  });

  try {
    const outcome = yield* Effect.promise(
      async () => await entry.fetch(options, { meta })
    );

    return { before, outcome };
  } finally {
    stop();
  }
});
