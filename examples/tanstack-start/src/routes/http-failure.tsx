import { EffectErrorDetails } from "@effect-api-query/shared/ui/effect-error-details.tsx";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { PageLayout, Panel } from "../components/page-layout.tsx";

const HttpFailurePage = () => {
  const { httpQuery } = Route.useRouteContext();
  const failure = useQuery(httpQuery.diagnostics.fail.queryOptions());

  return (
    <PageLayout
      description="The SSR integration omits failed queries from dehydration. The browser reruns the generated query and preserves its Effect cause."
      title="Refetch failed HTTP queries"
    >
      <div className="mt-8">
        <Panel title="Declared HTTP query failure">
          {failure.isPending ? (
            <p className="text-muted-foreground mt-3">
              Refetching in the browser…
            </p>
          ) : null}
          <EffectErrorDetails className="mt-4" error={failure.error} />
        </Panel>
      </div>
    </PageLayout>
  );
};

export const Route = createFileRoute("/http-failure")({
  component: HttpFailurePage,
  loader: async ({ context }) => {
    try {
      await context.queryClient.query(
        context.httpQuery.diagnostics.fail.queryOptions()
      );
    } catch {
      // oxlint-disable-next-line eslint/no-useless-return
      return;
    }
  },
});
