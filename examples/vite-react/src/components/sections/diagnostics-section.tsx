import { DiagnosticControls } from "@effect-api-query/shared/ui/diagnostic-controls.tsx";
import { useMutation } from "@tanstack/react-query";

import type { ViteReactApplication } from "../../lib/application.ts";

export const DiagnosticsSection = ({
  application,
}: {
  readonly application: ViteReactApplication;
}) => {
  const declaredFailure = useMutation(
    application.rpcQuery.diagnostics.fail.mutationOptions({
      rpcOptions: { headers: { "x-request-source": "diagnostics-panel" } },
    })
  );

  return (
    <section className="border-border bg-card shadow-shadow/40 space-y-4 border p-6 shadow-2xl">
      <h2 className="display-heading text-foreground text-2xl font-bold">
        Failures and cancellation
      </h2>
      <p className="text-muted-foreground text-sm leading-6">
        Generated errors preserve their Effect causes. Cancelling the query
        interrupts its RPC Effect on the server.
      </p>
      <DiagnosticControls
        application={application}
        failure={declaredFailure}
        transport="rpc"
      />
    </section>
  );
};
