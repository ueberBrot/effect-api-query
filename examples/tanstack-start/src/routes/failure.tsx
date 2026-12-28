import { EffectErrorDetails } from "@effect-api-query/shared/ui/effect-error-details.tsx";
import { noop, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { PageLayout, Panel } from "../components/page-layout.tsx";

interface FailurePanelProps {
  readonly error: unknown;
  readonly title: string;
}

const FailurePanel = ({ error, title }: FailurePanelProps) => (
  <Panel title={title}>
    {error === null ? (
      <p className="text-muted-foreground mt-3">Refetching in the browser…</p>
    ) : null}
    <EffectErrorDetails className="mt-4" error={error} />
  </Panel>
);

const FailurePage = () => {
  const { httpQuery, rpcQuery } = Route.useRouteContext();
  const http = useQuery(httpQuery.diagnostics.fail.queryOptions());
  const rpc = useQuery(rpcQuery.diagnostics.fail.queryOptions());

  return (
    <PageLayout
      description="The SSR integration omits failed queries from dehydration. The browser reruns the generated queries and preserves their Effect causes."
      title="Refetch failed queries"
    >
      <div className="mt-8 grid gap-6">
        <FailurePanel error={http.error} title="Declared HTTP query failure" />
        <FailurePanel error={rpc.error} title="Declared RPC query failure" />
      </div>
    </PageLayout>
  );
};

export const Route = createFileRoute("/failure")({
  component: FailurePage,
  loader: async ({ context }) => {
    await Promise.all([
      context.queryClient
        .query(context.httpQuery.diagnostics.fail.queryOptions())
        .catch(noop),
      context.queryClient
        .query(context.rpcQuery.diagnostics.fail.queryOptions())
        .catch(noop),
    ]);
  },
});
