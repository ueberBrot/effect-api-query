import type { UseMutationResult } from "@tanstack/react-query";

import {
  describeSlowQueryCancellation,
  useSlowQueryCancellation,
} from "../use-slow-query-cancellation.ts";
import type { SlowQueryApplication } from "../use-slow-query-cancellation.ts";
import { ActionButton } from "./action-button.tsx";
import { EffectErrorDetails } from "./effect-error-details.tsx";

const labels = {
  rpc: {
    fail: "Trigger declared failure",
    start: "Start slow query",
    cancel: "Cancel query",
    messagePrefix: "",
  },
  http: {
    fail: "Trigger HTTP declared failure",
    start: "Start slow HTTP query",
    cancel: "Cancel HTTP query",
    messagePrefix: "HTTP: ",
  },
} as const;

export const DiagnosticControls = <Data, Failure>({
  application,
  failure,
  transport,
}: {
  readonly application: SlowQueryApplication;
  readonly failure: Pick<
    UseMutationResult<Data, Failure, void>,
    "error" | "mutate"
  >;
  readonly transport: "rpc" | "http";
}) => {
  const slowQuery = useSlowQueryCancellation(application, transport);
  const message = describeSlowQueryCancellation(slowQuery.state);
  const label = labels[transport];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-3">
        <ActionButton
          onClick={() => {
            failure.mutate();
          }}
          variant="danger"
        >
          {label.fail}
        </ActionButton>
        <ActionButton
          disabled={!slowQuery.canStart}
          onClick={() => {
            void slowQuery.start();
          }}
          variant="secondary"
        >
          {label.start}
        </ActionButton>
        <ActionButton
          disabled={!slowQuery.canCancel}
          onClick={() => {
            void slowQuery.cancel();
          }}
          variant="secondary"
        >
          {label.cancel}
        </ActionButton>
      </div>
      <EffectErrorDetails error={failure.error} />
      {slowQuery.state._tag === "Failed" ? (
        <EffectErrorDetails error={slowQuery.state.error} />
      ) : null}
      {message === undefined ? null : (
        <p className="text-sm">{`${label.messagePrefix}${message}`}</p>
      )}
    </div>
  );
};
