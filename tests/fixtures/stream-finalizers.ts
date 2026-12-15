import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

export const finalizerStyles = ["ensuring", "acquireRelease"] as const;

export type FinalizerStyle = (typeof finalizerStyles)[number];

export const releaseDefects = Cause.combine(
  Cause.die(new Error("first release failed")),
  Cause.die(new Error("second release failed"))
);

export const withFinalizer = <A, E, R, R2>(
  style: FinalizerStyle,
  stream: Stream.Stream<A, E, R>,
  release: Effect.Effect<unknown, never, R2>
) =>
  style === "ensuring"
    ? stream.pipe(Stream.ensuring(release))
    : Stream.unwrap(
        Effect.acquireRelease(Effect.void, () => release).pipe(
          Effect.as(stream)
        )
      );
