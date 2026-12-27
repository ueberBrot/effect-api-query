import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberHandle from "effect/FiberHandle";
import * as Stream from "effect/Stream";

export const publishStream = Effect.fnUntraced(function* publishStream<A, E, R>(
  source: Stream.Stream<A, E, R>,
  {
    size,
    maxWaitMs,
    stopped,
  }: {
    readonly size: number | "latest";
    readonly maxWaitMs?: number | undefined;
    /** Ends a source that emits without a pause, where an interruption would arrive late. */
    readonly stopped?: () => boolean;
  },
  publish: (values: readonly A[]) => void
) {
  const deadline = yield* FiberHandle.make();
  let first = true;
  let pending: A[] = [];

  const flush = Effect.sync(() => {
    if (pending.length > 0) {
      const values = pending;
      pending = [];
      publish(values);
    }
  });

  const flushOrStop = Effect.andThen(flush, () =>
    stopped?.() === true ? Effect.interrupt : Effect.void
  );

  yield* source.pipe(
    Stream.runForEach((value) =>
      Effect.suspend(() => {
        const opensBatch = pending.length === 0;

        if (size === "latest") {
          pending = [value];
        } else {
          pending.push(value);
        }

        if (first || pending.length === size) {
          first = false;

          return flushOrStop;
        }

        return opensBatch && maxWaitMs !== undefined
          ? FiberHandle.run(
              deadline,
              Effect.sleep(maxWaitMs).pipe(Effect.andThen(flush))
            )
          : Effect.void;
      })
    ),
    Effect.onExit((exit) =>
      Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
        ? Effect.void
        : flush
    )
  );
}, Effect.scoped);
