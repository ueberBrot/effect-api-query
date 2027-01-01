import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { retentionSeed } from "./stream-history";
import type { HistoryCase, HistoryEnding, Retention } from "./stream-history";
import { recordPublications } from "./stream-publications";
import { makeStreamRun } from "./stream-run";

export const observeHistory = Effect.fnUntraced(function* observeHistory(
  { previous, values, ...policy }: typeof HistoryCase.Type,
  ending: HistoryEnding | "cancelOnWrite"
) {
  const visible: (readonly number[] | undefined)[] = [];
  const iterator = values.values();

  const read = () => {
    visible.push(query.read());
  };

  const source: Stream.Stream<number> = Stream.fromPull(
    Effect.succeed(
      Effect.gen(function* next() {
        read();
        const step = iterator.next();

        if (step.done !== true) {
          return [step.value] as const;
        }

        if (ending === "interrupt") {
          return yield* Effect.interrupt;
        }

        if (ending === "cancel") {
          void query.cancel();

          return yield* Effect.never;
        }

        return yield* ending === "failure" ? Effect.die(failure) : Cause.done();
      })
    )
  );

  const { client, watch, failure, prepare } = yield* makeStreamRun(source);

  const query = prepare(watch.streamedOptions({ ...policy, retry: false }));

  if (previous !== undefined) {
    client.setQueryData(query.queryKey, previous);
  }

  const { publications, stop } = recordPublications(client, () => {
    if (ending === "cancelOnWrite" && visible.length === values.length) {
      read();
      void query.cancel();
    }
  });

  try {
    const { outcome } = yield* Effect.promise(query.start);

    return {
      visible,
      publications,
      cached: query.read(),
      outcome,
    };
  } finally {
    stop();
  }
});

export const observeRetention = Effect.fnUntraced(function* observeRetention(
  scenario: typeof Retention.Type
) {
  const { seed, maxChunks, incoming } = scenario;
  const { client, watch } = yield* makeStreamRun(Stream.succeed(incoming));

  const options = watch.streamedOptions({
    maxChunks,
    refetchMode: "append",
    structuralSharing: false,
  });

  const reads: number[] = [];

  const history = retentionSeed(scenario);

  if (seed !== "sparse") {
    for (const index of history.keys()) {
      Object.defineProperty(history, index, {
        get() {
          reads.push(index);

          return index;
        },
      });
    }
  }

  const original = Object.freeze(history);
  client.setQueryData(options.queryKey, original);
  reads.length = 0;
  const result = yield* Effect.promise(async () => await client.query(options));

  return {
    reads,
    values: [...result],
    slots: Object.keys(result),
    seedIntact: Object.hasOwn(original, 0) === (seed !== "sparse"),
  };
});
