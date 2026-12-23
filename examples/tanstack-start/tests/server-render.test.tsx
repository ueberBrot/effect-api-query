import { startExampleRpcServer } from "@effect-api-query/server";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { createTanStackStartRouter } from "../src/router.tsx";

describe("TanStack Start server rendering", () => {
  let serverScope: Scope.Closeable | undefined;

  beforeEach(async () => {
    serverScope = await Effect.runPromise(Scope.make());
  });

  afterEach(async () => {
    if (serverScope !== undefined) {
      await Effect.runPromise(Scope.close(serverScope, Exit.void));
    }
  });

  it("renders a cancelled server snapshot from generated query and stream options", async () => {
    if (serverScope === undefined) {
      throw new Error("Server scope was not initialized");
    }

    const server = await Effect.runPromise(
      startExampleRpcServer().pipe(Scope.provide(serverScope))
    );

    const router = await createTanStackStartRouter({
      history: createMemoryHistory({ initialEntries: ["/"] }),
      rpcUrl: server.rpcUrl,
    });

    try {
      await router.load();
      const html = renderToString(<RouterProvider router={router} />);
      const { queryClient, rpcQuery } = router.options.context;

      expect(html).toMatch(/Ada Lovelace.*Edsger Dijkstra/su);
      expect(html).toMatch(/4.*of.*12.*loaded.*Page.*1/su);
      expect(html).toMatch(
        /Accumulated stream.*Connection opened.*Current state:/su
      );
      expect({
        directoryCount: queryClient.getQueryData(rpcQuery.users.list.queryKey())
          ?.length,
        page: queryClient.getQueryData(
          rpcQuery.users.page.infiniteKey({ input: { cursor: 0, pageSize: 4 } })
        ),
      }).toMatchObject({
        directoryCount: 12,
        page: {
          pageParams: [0],
          pages: [
            {
              total: 12,
              users: [
                { id: 1, locale: "en", name: "Ada Lovelace" },
                { id: 2, locale: "nl", name: "Edsger Dijkstra" },
                { id: 3, locale: "en", name: "Alan Turing" },
                { id: 4, locale: "en", name: "Barbara Liskov" },
              ],
            },
          ],
        },
      });
      expect({
        accumulatedStatus: queryClient.getQueryState(
          rpcQuery.diagnostics.stream.streamedKey({ maxChunks: "unbounded" })
        )?.fetchStatus,
        accumulated: queryClient.getQueryData(
          rpcQuery.diagnostics.stream.streamedKey({ maxChunks: "unbounded" })
        ),
        liveStatus: queryClient.getQueryState(
          rpcQuery.diagnostics.stream.liveKey()
        )?.fetchStatus,
        live: queryClient.getQueryData(rpcQuery.diagnostics.stream.liveKey()),
      }).toStrictEqual({
        accumulatedStatus: "idle",
        accumulated: ["Connection opened"],
        liveStatus: "idle",
        live: "Connection opened",
      });
    } finally {
      await router.options.context.dispose();
    }
  });

  it("renders generated HTTP directory and page queries in the server snapshot", async () => {
    if (serverScope === undefined) {
      throw new Error("Server scope was not initialized");
    }

    const server = await Effect.runPromise(
      startExampleRpcServer().pipe(Scope.provide(serverScope))
    );

    const router = await createTanStackStartRouter({
      history: createMemoryHistory({ initialEntries: ["/http"] }),
      rpcUrl: server.rpcUrl,
    });

    try {
      await router.load();
      const html = renderToString(<RouterProvider router={router} />);
      const { httpQuery, queryClient, rpcQuery } = router.options.context;

      expect(html).toContain("HTTP users");
      expect(html).toMatch(
        /HTTP: (?:<!-- -->)?Ada Lovelace.*HTTP: (?:<!-- -->)?Edsger Dijkstra/su
      );
      expect(html).toMatch(/HTTP:.*4.*of.*12.*loaded/su);
      expect(html).toContain("HTTP user query skipped");
      expect({
        directoryCount: queryClient.getQueryData(
          httpQuery.users.list.queryKey()
        )?.length,
        page: queryClient.getQueryData(
          httpQuery.users.page.infiniteKey({
            input: { query: { cursor: 0, pageSize: 4 } },
          })
        ),
        rpcDirectory: queryClient.getQueryData(rpcQuery.users.list.queryKey()),
        fetching: queryClient.isFetching(),
      }).toMatchObject({
        directoryCount: 12,
        page: {
          pageParams: [0],
          pages: [
            { total: 12, users: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }] },
          ],
        },
        rpcDirectory: undefined,
        fetching: 0,
      });
    } finally {
      await router.options.context.dispose();
    }
  });
});
