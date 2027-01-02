// @vitest-environment jsdom

import { QueryClient } from "@tanstack/query-core";
import type { DehydratedState } from "@tanstack/query-core";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import { StrictMode, Suspense } from "react";
import { renderToString } from "react-dom/server";
import {
  afterEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";

import {
  createContractHydrationRegistry,
  createRpcQueryUtils,
  dehydrateQueries,
} from "#effect-api-query";
import { HydrateQueries } from "#effect-api-query/react";

import { makeUnusedRpcClient } from "../fixtures/effect-rpc";

const Account = Schema.Struct({ name: Schema.String, credits: Schema.BigInt });

const group = RpcGroup.make(Rpc.make("account", { success: Account }));

const registry = createContractHydrationRegistry(group);

const slowRegistry = createContractHydrationRegistry(
  RpcGroup.make(
    Rpc.make("account", {
      success: Account.pipe(
        Schema.middlewareDecoding((decoding) =>
          Effect.andThen(
            Effect.promise(async () => {
              await Promise.resolve();
            }),
            decoding
          )
        )
      ),
    })
  )
);

const rpc = createRpcQueryUtils(group, { client: makeUnusedRpcClient(group) });

const accountOptions = rpc.account.queryOptions({ staleTime: Infinity });

const createClient = () => {
  const client = new QueryClient();
  onTestFinished(() => {
    client.clear();
  });

  return client;
};

const snapshotOf = async (credits: bigint, updatedAt = 1) => {
  const server = createClient();

  server.setQueryData(
    accountOptions.queryKey,
    { name: "Ada", credits },
    { updatedAt }
  );

  return await dehydrateQueries(server, registry);
};

const withoutCredits = async (): Promise<DehydratedState> => {
  const state = await snapshotOf(41n);

  return {
    ...state,
    queries: state.queries.map((query) => ({
      ...query,
      state: { ...query.state, data: { name: "Ada" } },
    })),
  };
};

const AccountCard = () => {
  const { data } = useQuery(accountOptions);

  return <p>{data ? `${data.name}: ${data.credits + 1n}` : "Loading"}</p>;
};

describe(HydrateQueries, () => {
  afterEach(() => {
    cleanup();
  });

  it("shows decoded data on the first server and client render", async () => {
    const state = await snapshotOf(41n);

    const app = (queryClient: QueryClient) => (
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <HydrateQueries registry={registry} state={state}>
            <AccountCard />
          </HydrateQueries>
        </QueryClientProvider>
      </StrictMode>
    );

    expect(renderToString(app(createClient()))).toBe("<p>Ada: 42</p>");
    render(app(createClient()));
    expect(screen.getByText("Ada: 42")).toBeDefined();
  });

  it("hydrates the QueryClient from its prop and accepts a missing snapshot", async () => {
    const queryClient = createClient();

    const app = (state: DehydratedState | null) => (
      <HydrateQueries
        queryClient={queryClient}
        registry={registry}
        state={state}
      >
        <p>Ready</p>
      </HydrateQueries>
    );

    const { rerender } = render(app(null));
    expect(screen.getByText("Ready")).toBeDefined();
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
    rerender(app(await snapshotOf(41n)));
    expect(queryClient.getQueryData(accountOptions.queryKey)?.credits).toBe(
      41n
    );
  });

  it("replaces cached data only with a newer snapshot", async () => {
    const queryClient = createClient();

    const app = (state: DehydratedState) => (
      <QueryClientProvider client={queryClient}>
        <HydrateQueries registry={registry} state={state}>
          <AccountCard />
        </HydrateQueries>
      </QueryClientProvider>
    );

    const { rerender } = render(app(await snapshotOf(41n, 2)));
    rerender(app(await snapshotOf(10n, 1)));
    expect(screen.getByText("Ada: 42")).toBeDefined();
    rerender(app(await snapshotOf(99n, 3)));
    await screen.findByText("Ada: 100");
  });

  it("suspends while an asynchronous codec decodes", async () => {
    const state = await snapshotOf(41n);
    const queryClient = createClient();
    const showFallback = vi.fn<() => string>(() => "Decoding");
    const Fallback = () => <p>{showFallback()}</p>;

    await act(async () => {
      render(
        <QueryClientProvider client={queryClient}>
          <Suspense fallback={<Fallback />}>
            <HydrateQueries registry={slowRegistry} state={state}>
              <AccountCard />
            </HydrateQueries>
          </Suspense>
        </QueryClientProvider>
      );
      await Promise.resolve();
    });
    expect(showFallback).toHaveBeenCalledWith();
    expect(screen.getByText("Ada: 42")).toBeDefined();
  });

  it("throws a decoding failure and leaves the cache unchanged", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const queryClient = createClient();
    const state = await withoutCredits();
    expect(() =>
      render(
        <HydrateQueries
          queryClient={queryClient}
          registry={registry}
          state={state}
        >
          <p>Ready</p>
        </HydrateQueries>
      )
    ).toThrow("credits");
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
    consoleError.mockRestore();
  });

  it("reports only the missing React 19 when an asynchronous codec fails on React 18", async () => {
    vi.doMock(import("react"), async (importOriginal) =>
      Object.fromEntries(
        Object.entries(await importOriginal()).filter(
          ([name]) => name !== "use"
        )
      )
    );
    vi.resetModules();
    const react18 = await import("#effect-api-query/react");
    const state = await withoutCredits();
    expect(() =>
      renderToString(
        <react18.HydrateQueries
          queryClient={createClient()}
          registry={slowRegistry}
          state={state}
        />
      )
    ).toThrow("needs React 19");
    vi.doUnmock("react");
    vi.resetModules();
  });
});
