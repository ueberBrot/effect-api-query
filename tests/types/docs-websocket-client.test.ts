import { QueryClient } from "@tanstack/react-query";
import * as Effect from "effect/Effect";
import { expect, it, onTestFinished, vi } from "vitest";

import { gate } from "../fixtures/async";
import { rpc } from "./docs-websocket-client.ts";

it("opens the connection on the first request", async () => {
  const urls: string[] = [];
  const opened = gate();
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  vi.stubGlobal(
    "WebSocket",
    class extends EventTarget {
      constructor(url: string) {
        super();
        urls.push(url);
        opened.open();
      }
      close() {
        this.dispatchEvent(new Event("close"));
      }
    }
  );

  const options = rpc.users.get.queryOptions({ input: { id: 1 } });
  expect(urls).toStrictEqual([]);

  const read = Promise.allSettled([
    new QueryClient().query({ ...options, retry: false }),
  ]);
  try {
    await Effect.runPromise(opened.await.pipe(Effect.timeout("2 seconds")));
    expect(urls).toStrictEqual(["ws://localhost:3000/rpc"]);
  } finally {
    await rpc.dispose();
  }
  await expect(read).resolves.toMatchObject([
    { status: "rejected", reason: expect.any(Error) },
  ]);
});
