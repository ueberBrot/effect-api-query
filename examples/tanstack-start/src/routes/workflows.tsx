import {
  HttpWorkflowsExample,
  WorkflowPage,
} from "@effect-api-query/shared/http-workflows/app.tsx";
import { startHttpWorkflows } from "@effect-api-query/shared/http-workflows/application.ts";
import type { HttpWorkflows } from "@effect-api-query/shared/http-workflows/application.ts";
import { onPermanentPageHide } from "@effect-api-query/shared/pagehide.ts";
import { EffectErrorDetails } from "@effect-api-query/shared/ui/effect-error-details.tsx";
import { createFileRoute } from "@tanstack/react-router";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { useEffect, useState } from "react";

import { reportCleanupFailure } from "../lib/application.ts";

const WorkflowsPage = () => {
  const { example } = Route.useSearch();
  const [application, setApplication] = useState<HttpWorkflows>();
  const [error, setError] = useState<unknown>();
  useEffect(() => {
    let active = true;
    let acquired: HttpWorkflows | undefined;
    void (async () => {
      try {
        const value = await startHttpWorkflows(window.location.origin);
        acquired = value;

        if (active) {
          setApplication(value);
        } else {
          await reportCleanupFailure(value.dispose());
        }
      } catch (error_) {
        if (active) {
          setError(error_);
        }
      }
    })();

    const dispose = () => {
      if (!active) {
        return;
      }

      active = false;

      if (acquired !== undefined) {
        void reportCleanupFailure(acquired.dispose());
      }
    };

    const unsubscribe = onPermanentPageHide(dispose);

    return () => {
      unsubscribe();
      dispose();
    };
  }, []);

  return application === undefined ? (
    <main className="p-8">
      <p>Opening HTTP workflows…</p>
      <EffectErrorDetails className="mt-4" error={error} />
    </main>
  ) : (
    <HttpWorkflowsExample
      application={application}
      page={example}
      basePath="/workflows"
    />
  );
};

export const Route = createFileRoute("/workflows")({
  component: WorkflowsPage,
  validateSearch: (search: { readonly example?: unknown }) => {
    const result = Schema.decodeUnknownResult(WorkflowPage)(search.example);

    return {
      example: Result.isSuccess(result) ? result.success : ("events" as const),
    };
  },
});
