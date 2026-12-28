import { startOperationSession } from "@effect-api-query/shared/operation-session.ts";
import { onPermanentPageHide } from "@effect-api-query/shared/pagehide.ts";
import { defaultShouldDehydrateQuery } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import type { RouterHistory } from "@tanstack/react-router";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { dehydrateQueries, hydrateQueries } from "@ueberbrot/effect-api-query";

import {
  ErrorPage,
  NotFoundPage,
  PendingPage,
} from "./components/router-status.tsx";
import {
  reportCleanupFailure,
  startTanStackStartApplication,
} from "./lib/application.ts";
import type { TanStackStartApplication } from "./lib/application.ts";
import {
  makeHydrationRegistry,
  parseSnapshot,
} from "./lib/hydration-registry.ts";
import { startRequestApplication } from "./lib/server-host.ts";
import { routeTree } from "./routeTree.gen.ts";

export interface RouterOptions {
  readonly history?: RouterHistory;
  readonly isServer?: boolean;
  readonly scrollRestoration?: boolean;
}

export type CreateTanStackStartRouterOptions = RouterOptions &
  (
    | {
        readonly application: TanStackStartApplication;
        readonly rpcUrl?: never;
      }
    | { readonly application?: never; readonly rpcUrl: string }
  );

export const createTanStackStartRouter = async (
  options: CreateTanStackStartRouterOptions
) => {
  const {
    history,
    isServer = typeof document === "undefined",
    scrollRestoration = true,
  } = options;

  const application =
    options.application ??
    (await startTanStackStartApplication({ rpcUrl: options.rpcUrl }));

  const dispose = () => {
    void reportCleanupFailure(application.dispose());
  };

  const { queryClient } = application;
  const registry = makeHydrationRegistry(application.keyPrefix);

  const router = createRouter({
    context: { ...application, isServer },
    dehydrate: async () => ({
      snapshot: JSON.stringify(await dehydrateQueries(queryClient, registry)),
    }),
    hydrate: async ({ snapshot }) => {
      await hydrateQueries(queryClient, registry, parseSnapshot(snapshot));
    },
    defaultErrorComponent: ErrorPage,
    defaultNotFoundComponent: NotFoundPage,
    defaultPendingComponent: PendingPage,
    defaultPendingMs: 150,
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
    ...(history && { history }),
    isServer,
    routeTree,
    scrollRestoration,
  });

  setupRouterSsrQueryIntegration({
    dehydrateOptions: {
      shouldDehydrateQuery: (query) =>
        defaultShouldDehydrateQuery(query) &&
        query.state.error === null &&
        query.state.fetchFailureReason === null &&
        !registry.matches(query.queryKey),
    },
    queryClient,
    router,
  });

  if (router.isServer) {
    router.serverSsrLifecycle = {
      ...router.serverSsrLifecycle,
      onServerSsrAttach: [
        ...(router.serverSsrLifecycle?.onServerSsrAttach ?? []),
        (serverSsr) => {
          serverSsr.onCleanup(dispose);
        },
      ],
    };
  } else if (typeof window !== "undefined") {
    onPermanentPageHide(dispose);
  }

  return router;
};

const startApplication = createIsomorphicFn()
  .server(async () => await startRequestApplication(getRequest()))
  .client(async () => {
    const sessionFetch = await startOperationSession("/rpc");

    return await startTanStackStartApplication({
      rpcUrl: "/rpc",
      fetch: sessionFetch,
    });
  });

export const getRouter = async () =>
  await createTanStackStartRouter({ application: await startApplication() });

declare module "@tanstack/react-router" {
  interface Register {
    router: Awaited<ReturnType<typeof getRouter>>;
  }
}
