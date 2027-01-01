import { differs, pass } from "@tanstack/oracles";
import type { Observation } from "@tanstack/oracles";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

export type Checkpoints = Readonly<
  Record<Observation["checkpoint"], Observation["value"]>
>;

export const effectChecks = <History, Expected extends Checkpoints>(
  id: string,
  model: (history: History) => Expected,
  execute: (history: History) => Effect.Effect<Checkpoints, never, Scope.Scope>
) => ({
  id,
  model,
  driver: async (
    history: History,
    observe: (checkpoint: string, value: Observation["value"]) => void
  ) => {
    try {
      const result = await Effect.runPromise(
        execute(history).pipe(Effect.scoped, Effect.timeout("2 seconds"))
      );

      for (const [checkpoint, value] of Object.entries(result)) {
        observe(checkpoint, value instanceof Error ? String(value) : value);
      }
    } catch (error) {
      observe("error", String(error));
    }
  },
  check: (_: History, trace: readonly Observation[], expected: Expected) => {
    const checkpoints = Object.entries(expected).map(([checkpoint, value]) => ({
      checkpoint,
      value,
    }));

    return differs("history", id, trace, checkpoints) ?? pass;
  },
});

export const corruptObservation = (
  law: string,
  enumerated: string | number,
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
