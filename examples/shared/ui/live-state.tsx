import { EffectErrorDetails } from "./effect-error-details.tsx";

export const LiveState = ({
  error,
  state,
}: {
  readonly error: Error | null;
  readonly state: string | undefined;
}) => (
  <div className="border-border bg-background border p-5">
    <p className="display-heading text-brand-300 text-sm font-bold">
      Live query: latest only
    </p>
    <p className="display-heading text-foreground mt-5 text-2xl font-black">
      Current state:{" "}
      {state ?? (error === null ? "Waiting for an update…" : "Unavailable")}
    </p>
    <p className="text-text-subtle mt-2 text-sm">
      Earlier states are replaced.
    </p>
    <EffectErrorDetails className="mt-4" error={error} />
  </div>
);
