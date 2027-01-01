import { differs, pass } from "@tanstack/oracles";
import type { Observation } from "@tanstack/oracles";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

import type { observeHistory } from "./observe-history";
import type { observeWindow } from "./observe-window";

export type StreamCheckpoints = Effect.Success<
  ReturnType<typeof observeHistory | typeof observeWindow>
>;

export const recordStream = async (
  run: Effect.Effect<StreamCheckpoints, never, Scope.Scope>,
  observe: (checkpoint: string, value: Observation["value"]) => void
) => {
  try {
    const result = await Effect.runPromise(
      run.pipe(Effect.scoped, Effect.timeout("2 seconds"))
    );

    for (const [checkpoint, value] of Object.entries(result)) {
      observe(checkpoint, value instanceof Error ? String(value) : value);
    }
  } catch (error) {
    observe("error", String(error));
  }
};

export const checkStream = (
  law: string,
  trace: readonly Observation[],
  expected: StreamCheckpoints
) => {
  const checkpoints = Object.entries(expected).map(([checkpoint, value]) => ({
    checkpoint,
    value,
  }));

  return differs("history", law, trace, checkpoints) ?? pass;
};

export const streamCalibration = (
  law: string,
  enumerated: string,
  { name, checkpoint, value }: Observation & { name: string }
) => ({
  name,
  law,
  history: { enumerated },
  corrupt: (trace: readonly Observation[]) =>
    trace.map((step) =>
      step.checkpoint === checkpoint ? { ...step, value } : step
    ),
});
