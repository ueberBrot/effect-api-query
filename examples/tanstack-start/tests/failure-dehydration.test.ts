import { User } from "@effect-api-query/contracts";
import { startExampleRpcServer } from "@effect-api-query/server";
import type { QueryKey } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { attachRouterServerSsrUtils } from "@tanstack/react-start/server";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { startScoped } from "../../server/tests/fixtures/example-server.ts";
import type { TanStackStartApplication } from "../src/lib/application.ts";
import { createTanStackStartRouter } from "../src/router.tsx";

describe("TanStack Start router dehydration", () => {
  const applications: TanStackStartApplication[] = [];

  afterEach(async () => {
    await Promise.all(
      applications.splice(0).map(async ({ dispose }) => {
        await dispose();
      })
    );

    vi.unstubAllGlobals();
  });

  it("omits a successful cache entry that retains an earlier failure", async () => {
    await using server = await startScoped(startExampleRpcServer());

    const router = await createTanStackStartRouter({
      history: createMemoryHistory({ initialEntries: ["/"] }),
      rpcUrl: server.rpcUrl,
      scrollRestoration: false,
    });

    const application = router.options.context;
    applications.push(application);
    attachRouterServerSsrUtils({ manifest: undefined, router });

    try {
      const options = application.rpcQuery.users.list.queryOptions();
      const failure = new Error("Server-only failure");
      await expect(
        application.queryClient.query({
          ...options,
          retry: false,
          queryFn: () => {
            throw failure;
          },
        })
      ).rejects.toBe(failure);
      application.queryClient.setQueryData(options.queryKey, []);
      expect(
        application.queryClient.getQueryState(options.queryKey)
      ).toMatchObject({
        status: "success",
        fetchStatus: "idle",
        fetchFailureReason: failure,
      });
      const dehydrated = await router.options.dehydrate?.();
      expect(dehydrated).not.toHaveProperty("query.initial");
      expect(JSON.parse(dehydrated?.snapshot ?? "")).toMatchObject({
        queries: [],
      });
    } finally {
      router.serverSsr?.cleanup();
    }
  });

  it.each([
    { route: "/", adapter: "rpc" },
    { route: "/http", adapter: "http" },
  ] as const)(
    "round-trips $adapter query data through the router hooks without refetching",
    async ({ route, adapter }) => {
      await using server = await startScoped(startExampleRpcServer());

      const serverRouter = await createTanStackStartRouter({
        history: createMemoryHistory({ initialEntries: [route] }),
        rpcUrl: server.rpcUrl,
        scrollRestoration: false,
      });

      const serverApplication = serverRouter.options.context;
      applications.push(serverApplication);
      attachRouterServerSsrUtils({ manifest: undefined, router: serverRouter });

      await serverRouter.load();
      const dehydrated = await serverRouter.options.dehydrate?.();

      if (dehydrated === undefined) {
        throw new Error("Router dehydration is not configured");
      }

      serverRouter.serverSsr?.setRenderFinished();

      const browserWindow = Object.assign(new EventTarget(), {
        origin: "http://localhost",
      });

      vi.stubGlobal("window", browserWindow);

      const browserRouter = await createTanStackStartRouter({
        history: createMemoryHistory({ initialEntries: [route] }),
        isServer: false,
        rpcUrl: server.rpcUrl,
        scrollRestoration: false,
      });

      const browserApplication = browserRouter.options.context;
      applications.push(browserApplication);

      const usersKey =
        adapter === "http"
          ? browserApplication.httpQuery.users.list.queryKey()
          : browserApplication.rpcQuery.users.list.queryKey();

      const pagesKey =
        adapter === "http"
          ? browserApplication.httpQuery.users.page.infiniteKey({
              input: { query: { cursor: 0, pageSize: 4 } },
            })
          : browserApplication.rpcQuery.users.page.infiniteKey({
              input: {
                cursor: 0,
                pageSize: 4,
              },
            });

      const watchedKeys: readonly QueryKey[] = [usersKey, pagesKey];
      let duplicateFetches = 0;

      const unsubscribe = browserApplication.queryClient
        .getQueryCache()
        .subscribe((event) => {
          if (
            watchedKeys.some(
              (queryKey) =>
                event.query.queryHash ===
                browserApplication.queryClient
                  .getQueryCache()
                  .find({ queryKey })?.queryHash
            ) &&
            event.query.state.fetchStatus === "fetching"
          ) {
            duplicateFetches += 1;
          }
        });

      await browserRouter.options.hydrate?.(dehydrated);
      await browserRouter.load();

      const [user] =
        browserApplication.queryClient.getQueryData<readonly User[]>(
          usersKey
        ) ?? [];

      expect(user).toBeInstanceOf(User);
      expect(user?.name).toBe("Ada Lovelace");
      expect(
        browserApplication.queryClient.getQueryData(pagesKey)
      ).toMatchObject({
        pageParams: [0],
        pages: [
          { total: 12, users: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }] },
        ],
      });
      expect(duplicateFetches).toBe(0);
      unsubscribe();
      serverRouter.serverSsr?.cleanup();
    }
  );

  it("loads the failure route but omits its failed queries from router dehydration", async () => {
    await using server = await startScoped(startExampleRpcServer());

    const router = await createTanStackStartRouter({
      history: createMemoryHistory({ initialEntries: ["/failure"] }),
      rpcUrl: server.rpcUrl,
      scrollRestoration: false,
    });

    const application = router.options.context;
    applications.push(application);
    attachRouterServerSsrUtils({ manifest: undefined, router });

    await router.load();
    const dehydrated = await router.options.dehydrate?.();

    expect(
      [application.httpQuery, application.rpcQuery].map(({ diagnostics }) =>
        application.queryClient.getQueryState(diagnostics.fail.queryKey())
      )
    ).toMatchObject([
      { status: "error", error: { name: "EffectHttpApiQueryError" } },
      { status: "error", error: { name: "EffectRpcQueryError" } },
    ]);
    expect(dehydrated).not.toHaveProperty("query.initial");
    expect(JSON.parse(dehydrated?.snapshot ?? "")).toMatchObject({
      queries: [],
    });
    router.serverSsr?.cleanup();
  });
});
