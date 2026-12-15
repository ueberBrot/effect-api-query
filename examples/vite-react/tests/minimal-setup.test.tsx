// @vitest-environment jsdom

import { startExampleRpcServer } from "@effect-api-query/server";
import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { http, queryClient } from "../../../tests/types/docs-react-client.ts";
import { App, UserCard } from "../../../tests/types/docs-react-setup.tsx";

const documentedBaseUrl = "http://localhost:3000";

describe("minimal React setup recipe", () => {
  let scope: Scope.Closeable | undefined;

  beforeAll(async () => {
    scope = await Effect.runPromise(Scope.make());

    const server = await Effect.runPromise(
      startExampleRpcServer().pipe(Scope.provide(scope))
    );

    const nativeFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      async (input: URL, init?: RequestInit) =>
        await nativeFetch(
          input.href.replace(documentedBaseUrl, server.httpApiUrl),
          init
        )
    );
    queryClient.setDefaultOptions({ queries: { retry: false } });
  });

  afterAll(async () => {
    await queryClient.cancelQueries();
    queryClient.clear();
    await http.dispose();
    vi.unstubAllGlobals();

    if (scope !== undefined) {
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }
  });

  it("renders a user from the module-level Layer-owned HTTP utility tree", async () => {
    const view = render(<App />);
    await expect(
      view.findByRole("heading", { name: "Ada Lovelace" })
    ).resolves.toBeDefined();
    view.unmount();
  });

  it("shows the declared not-found failure", async () => {
    const view = render(
      <QueryClientProvider client={queryClient}>
        <UserCard id={404} />
      </QueryClientProvider>
    );

    await expect(view.findByRole("alert")).resolves.toHaveProperty(
      "textContent",
      "No user has ID 404."
    );
    view.unmount();
  });
});
