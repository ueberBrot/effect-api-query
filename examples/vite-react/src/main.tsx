import {
  HttpWorkflowsExample,
  WorkflowPage,
} from "@effect-api-query/shared/http-workflows/app.tsx";
import { startHttpWorkflows } from "@effect-api-query/shared/http-workflows/application.ts";
import { startOperationSession } from "@effect-api-query/shared/operation-session.ts";
import { onPermanentPageHide } from "@effect-api-query/shared/pagehide.ts";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { ViteReactExample } from "./app.tsx";
import { startViteReactApplication } from "./lib/application.ts";

import "./styles/tailwind.css";

const container = document.querySelector("#root");

if (container === null) {
  throw new Error("The Vite React root element is missing");
}

const startSelectedExample = async () => {
  const page = Schema.decodeUnknownResult(WorkflowPage)(
    new URL(globalThis.location.href).searchParams.get("example")
  );

  const httpBaseUrl =
    import.meta.env.VITE_HTTP_BASE_URL ?? globalThis.location.origin;

  if (Result.isSuccess(page)) {
    const application = await startHttpWorkflows(httpBaseUrl);

    return {
      content: (
        <HttpWorkflowsExample application={application} page={page.success} />
      ),
      dispose: application.dispose,
    };
  }

  const application = await startViteReactApplication({
    rpcUrl: "/rpc",
    fetch: startOperationSession(),
    httpBaseUrl,
    directoryStorage: globalThis.sessionStorage,
  });

  return {
    content: <ViteReactExample application={application} />,
    dispose: async () => application.dispose({ discardPersistence: false }),
  };
};

const application = await startSelectedExample();
const root = createRoot(container);

root.render(<StrictMode>{application.content}</StrictMode>);

onPermanentPageHide(() => {
  root.unmount();
  void (async () => {
    try {
      await application.dispose();
    } catch (error) {
      console.error("Vite resource cleanup failed", error);
    }
  })();
});
