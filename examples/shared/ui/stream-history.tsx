import { ActionButton } from "./action-button.tsx";
import { EffectErrorDetails } from "./effect-error-details.tsx";

export const StreamHistory = ({
  bounded,
  error,
  isFetching,
  onReplay,
  updates,
}: {
  readonly bounded: boolean;
  readonly error: Error | null;
  readonly isFetching: boolean;
  readonly onReplay: (bounded: boolean) => void;
  readonly updates: readonly string[] | undefined;
}) => {
  const count = updates?.length ?? 0;

  return (
    <section
      aria-label="Accumulated stream history"
      className="border-border bg-background border p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="display-heading text-brand-300 text-sm font-bold">
          Accumulated stream: {bounded ? "newest 2 updates" : "keeps history"}
        </p>
        <span className="border-brand-900 bg-brand-950/80 text-brand-200 border px-3 py-1 text-xs font-bold">
          {String(count)} {count === 1 ? "update" : "updates"} retained
        </span>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <ActionButton
          disabled={isFetching}
          onClick={() => {
            onReplay(false);
          }}
          variant="secondary"
        >
          Replay full history
        </ActionButton>
        <ActionButton
          disabled={isFetching}
          onClick={() => {
            onReplay(true);
          }}
          variant="secondary"
        >
          Replay newest 2
        </ActionButton>
      </div>
      <p className="text-muted-foreground mt-3 text-sm">
        {bounded
          ? "Older updates are discarded as new ones arrive."
          : "Every update is retained."}
      </p>
      <ol className="mt-4 grid gap-2">
        {updates?.map((status, index) => (
          <li className="flex items-center gap-3 text-sm" key={status}>
            <span className="border-brand-900 bg-brand-950 text-brand-200 grid size-7 place-items-center border font-bold">
              {String(index + 1)}
            </span>
            <span>{status}</span>
          </li>
        ))}
        {updates === undefined && error === null ? (
          <li className="text-text-subtle text-sm">
            Waiting for the first update…
          </li>
        ) : null}
      </ol>
      <EffectErrorDetails className="mt-4" error={error} />
    </section>
  );
};
