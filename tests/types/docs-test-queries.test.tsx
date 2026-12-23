// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";

import { http } from "./docs-nextjs-api.ts";
import { UserCard } from "./docs-nextjs-user-card.tsx";
import { AppApi } from "./docs-readme-http-contract.ts";

afterEach(cleanup);

const makeTestClient = () =>
  new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });

const renderUser = (id: number, queryClient = makeTestClient()) =>
  render(
    <QueryClientProvider client={queryClient}>
      <UserCard id={id} />
    </QueryClientProvider>
  );

it("shows a cached user", () => {
  const queryClient = makeTestClient();
  queryClient.setQueryData(
    http.users.get.queryKey({ input: { params: { id: 7 } } }),
    { id: 7, name: "Ada" }
  );

  renderUser(7, queryClient);

  expect(screen.getByRole("heading").textContent).toBe("Ada");
});

const handlers = Layer.mergeAll(
  HttpApiBuilder.group(AppApi, "users", (users) =>
    users.handle("get", ({ params }) =>
      params.id === 7
        ? Effect.succeed({ id: 7, name: "Ada" })
        : Effect.fail("user-not-found" as const)
    )
  ),
  HttpApiBuilder.group(AppApi, "orders", (orders) =>
    orders.handle("list", () => Effect.succeed([{ id: 1, total: 20 }]))
  )
);

const server = HttpRouter.toWebHandler(
  HttpApiBuilder.layer(AppApi).pipe(
    Layer.provide([handlers, HttpServer.layerServices])
  ),
  { disableLogger: true }
);

beforeAll(() => {
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    server.handler(new Request(input, init))
  );
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await server.dispose();
});

it("loads a user from the handlers", async () => {
  renderUser(7);

  expect((await screen.findByRole("heading")).textContent).toBe("Ada");
});

it("shows the declared error", async () => {
  renderUser(8);

  expect((await screen.findByRole("alert")).textContent).toBe(
    "No user has ID 8."
  );
});
