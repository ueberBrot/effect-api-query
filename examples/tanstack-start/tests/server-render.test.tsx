import { startExampleRpcServer } from "@effect-api-query/server";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { startScoped } from "../../server/tests/fixtures/example-server.ts";
import { createTanStackStartRouter } from "../src/router.tsx";

describe("TanStack Start server rendering", () => {
  it("renders a cancelled server snapshot from generated query and stream options", async () => {
    await using server = await startScoped(startExampleRpcServer());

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
    await using server = await startScoped(startExampleRpcServer());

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
