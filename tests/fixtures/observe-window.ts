import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { recordPublications } from "./stream-publications";
import { makeStreamRun } from "./stream-run";
import type { WindowCase } from "./stream-window";

export const offerAtCurrentTime = (
  queue: Queue.Enqueue<number>,
  value: number
) => Queue.offer(queue, value).pipe(Effect.andThen(TestClock.adjust(0)));

export const observeWindow = Effect.fnUntraced(function* observeWindow({
  size,
  deadline,
  waits,
  quiet,
  ending,
  cancelOnWrite = false,
}: typeof WindowCase.Type & { readonly cancelOnWrite?: boolean }) {
  const queue = yield* Queue.unbounded<number, Cause.Done>();

  const clock = yield* Clock.Clock;
  const origin = clock.currentTimeMillisUnsafe();
  const now = () => clock.currentTimeMillisUnsafe() - origin;
  const arrivals: number[] = [];
  const visible: (number | readonly number[] | undefined)[] = [];
  const publishedAt: number[] = [];

  const source = Stream.fromQueue(queue).pipe(
    Stream.tap(() =>
      Effect.sync(() => {
        arrivals.push(now());
      })
    )
  );

  const { client, watch, failure, prepare } = yield* makeStreamRun(source);

  const { read, cancel, start } =
    size === "latest"
      ? prepare(watch.liveOptions({ coalesceMs: deadline, retry: false }))
      : prepare(
          watch.streamedOptions({
            maxChunks: "unbounded",
            publicationBatchSize: size,
            publicationMaxWaitMs: deadline,
            retry: false,
          })
        );

  const { publications, stop } = recordPublications(client, () => {
    publishedAt.push(now());

    if (cancelOnWrite) {
      void cancel();
    }
  });

  try {
    yield* Queue.offerAll(queue, cancelOnWrite ? [1, 2, 3] : [1]);
    const query = start();
    visible.push(read());

    for (const [index, delay] of waits.entries()) {
      yield* TestClock.adjust(delay);
      yield* offerAtCurrentTime(queue, index + 2);
      visible.push(read());
    }

    yield* TestClock.adjust(quiet);
    visible.push(read());

    if (ending === "cancel" && !cancelOnWrite) {
      yield* Effect.promise(cancel);
    } else if (ending === "failure") {
      yield* Queue.failCause(queue, Cause.die(failure));
    } else if (ending === "complete") {
      yield* Queue.end(queue);
    }

    const { outcome } = yield* Effect.promise(async () => await query);
    yield* TestClock.adjust(deadline);

    return {
      arrivals,
      visible,
      publishedAt,
      publications,
      cached: read(),
      outcome,
    };
  } finally {
    stop();
  }
});
