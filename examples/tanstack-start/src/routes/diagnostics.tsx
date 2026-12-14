import { ActionButton } from "@effect-api-query/shared/ui/action-button.tsx";
import { EffectErrorDetails } from "@effect-api-query/shared/ui/effect-error-details.tsx";
import {
  describeSlowQueryCancellation,
  useSlowQueryCancellation,
} from "@effect-api-query/shared/use-slow-query-cancellation.ts";
import { useMutation } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { PageLayout, Panel } from "../components/page-layout.tsx";

const DiagnosticsPage = () => {
  const application = Route.useRouteContext();

  const declaredFailure = useMutation(
    application.rpcQuery.diagnostics.fail.mutationOptions({
      rpcOptions: { headers: { "x-request-source": "diagnostics-panel" } },
    })
  );

  const slowQuery = useSlowQueryCancellation(application);
  const cancellationMessage = describeSlowQueryCancellation(slowQuery.state);

  return (
    <PageLayout
      description="Generated operations preserve Effect causes. Cancelling the query interrupts its RPC Effect on the server."
      title="Failures and cancellation"
    >
      <div className="mt-8">
        <Panel title="Runtime diagnostics">
          <div className="mt-5 flex flex-wrap gap-3">
            <ActionButton
              onClick={() => {
                declaredFailure.mutate();
              }}
              type="button"
              variant="danger"
            >
              Trigger declared failure
            </ActionButton>
            <ActionButton
              disabled={!slowQuery.canStart}
              onClick={() => {
                void slowQuery.start();
              }}
              type="button"
              variant="secondary"
            >
              Start slow query
            </ActionButton>
            <ActionButton
              disabled={!slowQuery.canCancel}
              onClick={() => {
                void slowQuery.cancel();
              }}
              type="button"
              variant="secondary"
            >
              Cancel query
            </ActionButton>
          </div>
          <EffectErrorDetails className="mt-4" error={declaredFailure.error} />
          {slowQuery.state._tag === "Failed" ? (
            <EffectErrorDetails
              className="mt-4"
              error={slowQuery.state.error}
            />
          ) : null}
          {cancellationMessage === undefined ? null : (
            <p className="text-text-tertiary mt-4 text-sm">
              {cancellationMessage}
            </p>
          )}
        </Panel>
      </div>
    </PageLayout>
  );
};

export const Route = createFileRoute("/diagnostics")({
  component: DiagnosticsPage,
});
