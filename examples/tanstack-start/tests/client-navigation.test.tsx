// @vitest-environment jsdom

import { startExampleRpcServer } from "@effect-api-query/server";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { startScoped } from "../../server/tests/fixtures/example-server.ts";
import type { TanStackStartApplication } from "../src/lib/application.ts";
import { createTanStackStartRouter } from "../src/router.tsx";

describe("TanStack Start client navigation", () => {
  let browserApplication: TanStackStartApplication | undefined;
  let server: AsyncDisposable | undefined;

  afterEach(async () => {
    cleanup();
    await browserApplication?.dispose();
    await server?.[Symbol.asyncDispose]();
  });

  const renderRoute = async (path: string) => {
    window.scrollTo = () => {};

    const started = await startScoped(startExampleRpcServer());
    server = started;

    const router = await createTanStackStartRouter({
      history: createMemoryHistory({ initialEntries: [path] }),
      rpcUrl: started.rpcUrl,
      scrollRestoration: false,
    });

    browserApplication = router.options.context;

    await router.load();
    render(<RouterProvider router={router} />);

    return router;
  };

  it("renders the loader failure and the default 404", async () => {
    const router = await renderRoute("/failure");
    await waitFor(() => {
      const failures = screen.getAllByRole("alert");
      expect(failures.map(({ textContent }) => textContent)).toStrictEqual([
        expect.stringContaining("EffectHttpApiQueryError"),
        expect.stringContaining("EffectRpcQueryError"),
      ]);
    });

    await act(async () => {
      router.history.push("/missing");
      await router.load();
    });
    await expect(
      screen.findByRole("heading", { name: "Page not found" })
    ).resolves.toBeDefined();
  });

  it("reloads the home loader while both stream views remain mounted", async () => {
    const router = await renderRoute("/");
    const history = { name: "Accumulated stream history" };
    await screen.findByRole("region", history);

    await act(async () => {
      await router.invalidate({ sync: true });
    });

    expect(router.state.matches.at(-1)?.status).toBe("success");
    await screen.findByRole("region", history);
    expect(screen.getByText(/^Current state:/u)).toBeDefined();
    expect(screen.queryByRole("heading", { name: "Route failed" })).toBeNull();
  });

  it("keeps the home page visible while a stream replays", async () => {
    await renderRoute("/");
    await screen.findByText("4 updates retained");
    let hidden = false;

    const observer = new MutationObserver(() => {
      hidden ||= screen.queryByText("Loading route") !== null;
    });

    observer.observe(document.body, { childList: true, subtree: true });
    fireEvent.click(
      screen.getByRole("button", { name: "Replay full history" })
    );
    await screen.findByText("1 update retained");
    observer.disconnect();
    expect(hidden).toBe(false);
  });
});
