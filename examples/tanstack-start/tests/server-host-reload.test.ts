// @vitest-environment node
import { fileURLToPath } from "node:url";

import * as Effect from "effect/Effect";
import { createServer, createServerModuleRunner } from "vite-plus";
import type { Plugin } from "vite-plus";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { gate } from "../../../tests/fixtures/async";
import type * as ServerHost from "../src/lib/server-host.ts";

const webHandler = "@effect-api-query/server/web-handler";

const hostModule = `
import * as Effect from "effect/Effect";

export const makeExampleHost = () =>
  Effect.acquireRelease(Effect.sync(globalThis.onExampleHostOpened), () =>
    Effect.sync(globalThis.onExampleHostClosed)
  );
`;

const replaceHost: Plugin = {
  name: "replace-example-host",
  enforce: "pre",
  resolveId: (id) => (id === webHandler ? `\0${webHandler}` : null),
  load: (id) => (id === `\0${webHandler}` ? hostModule : null),
};

describe("example host", () => {
  it("starts once on demand and closes when the dev server reloads", async () => {
    const onOpened = vi.fn<() => object>(() => ({}));
    vi.stubGlobal("onExampleHostOpened", onOpened);
    const closed = gate();
    const onClosed = vi.fn<() => void>(closed.open);
    vi.stubGlobal("onExampleHostClosed", onClosed);

    const server = await createServer({
      configFile: false,
      logLevel: "silent",
      optimizeDeps: { noDiscovery: true },
      plugins: [replaceHost],
      root: fileURLToPath(new URL("..", import.meta.url)),
      server: { middlewareMode: true, watch: null, ws: false },
    });

    onTestFinished(async () => {
      vi.unstubAllGlobals();
      await server.close();
    });

    const { ssr } = server.environments;
    const runner = createServerModuleRunner(ssr);

    const { getExampleHost } = await runner.import<typeof ServerHost>(
      "/src/lib/server-host.ts"
    );

    expect(onOpened).not.toHaveBeenCalled();

    const [first, second] = await Promise.all([
      getExampleHost(),
      getExampleHost(),
    ]);

    expect(first).toBe(second);
    expect(onOpened).toHaveBeenCalledOnce();
    expect(onClosed).not.toHaveBeenCalled();

    ssr.hot.send({ type: "full-reload" });

    await Effect.runPromise(closed.await.pipe(Effect.timeout("2 seconds")));
    expect(onClosed).toHaveBeenCalledOnce();
  });
});
