import { QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";

import { rpc } from "./docs-websocket-client.ts";

it("opens the connection on the first request", async () => {
  const urls: string[] = [];
  vi.stubGlobal(
    "WebSocket",
    class extends EventTarget {
      constructor(url: string) {
        super();
        urls.push(url);
      }
      close() {
        this.dispatchEvent(new Event("close"));
      }
    }
  );

  const options = rpc.users.get.queryOptions({ input: { id: 1 } });
  expect(urls).toStrictEqual([]);

  const read = new QueryClient().query({ ...options, retry: false });
  await expect.poll(() => urls).toStrictEqual(["ws://localhost:3000/rpc"]);

  await Promise.all([expect(read).rejects.toThrow(), rpc.dispose()]);
  vi.unstubAllGlobals();
});
