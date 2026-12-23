import { DiagnosticControls } from "@effect-api-query/shared/ui/diagnostic-controls.tsx";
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

  return (
    <PageLayout
      description="Generated operations preserve Effect causes. Cancelling the query interrupts its RPC Effect on the server."
      title="Failures and cancellation"
    >
      <div className="mt-8">
        <Panel title="Runtime diagnostics">
          <div className="mt-5">
            <DiagnosticControls
              application={application}
              failure={declaredFailure}
              transport="rpc"
            />
          </div>
        </Panel>
      </div>
    </PageLayout>
  );
};

export const Route = createFileRoute("/diagnostics")({
  component: DiagnosticsPage,
});
