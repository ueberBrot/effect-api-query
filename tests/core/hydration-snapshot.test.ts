import { afterAll, describe, expect, it } from "@effect/vitest";
import { QueryClient } from "@tanstack/query-core";
import type { DehydratedState } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import {
  HydrationCodecError,
  createContractHydrationRegistry,
  createRpcQueryUtils,
  dehydrateQueries,
  hydrateQueries,
} from "#effect-api-query";

import { captureFailure } from "../fixtures/async";
import { makeRpcTestClient } from "../fixtures/effect-rpc";
import { Profile } from "../types/docs-hydration-rich";

const group = RpcGroup.make(
  Rpc.make("profile.read", {
    payload: { id: Schema.Int },
    success: Profile,
    error: Schema.String,
  }),
  Rpc.make("profile.rename", {
    payload: { name: Schema.String },
    success: Profile,
  })
);

const profile = (id: number) =>
  new Profile({
    name: `Ada ${id}`,
    credits: BigInt(id) * 10n,
    avatar: new Uint8Array([id, 128, 255]),
  });

const scope = Scope.makeUnsafe();

const makeTree = async () => {
  const client = await Effect.runPromise(
    makeRpcTestClient(group, {
      "profile.read": ({ id }) => {
        if (id === 0) {
          return Effect.fail("missing");
        }

        return id === 7 ? Effect.never : Effect.succeed(profile(id));
      },
      "profile.rename": () => Effect.succeed(profile(9)),
    }).pipe(Scope.provide(scope))
  );

  return createRpcQueryUtils(group, { client });
};

describe("snapshot helpers", () => {
  afterAll(async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  });

  it("leaves out a successful query while it fetches again", async () => {
    const rpc = await makeTree();
    const registry = createContractHydrationRegistry(group);
    const server = new QueryClient();
    const options = rpc.profile.read.queryOptions({ input: { id: 7 } });
    server.setQueryData(options.queryKey, profile(7));
    const refetch = captureFailure(server.refetchQueries(options));

    expect(server.getQueryState(options.queryKey)?.fetchStatus).toBe(
      "fetching"
    );
    const state = await dehydrateQueries(server, registry);
    expect(state.queries).toStrictEqual([]);

    await server.cancelQueries(options);
    await refetch;
  });

  it("round-trips registered successful queries through JSON", async () => {
    const rpc = await makeTree();
    const registry = createContractHydrationRegistry(group);
    const server = new QueryClient();
    await server.query(rpc.profile.read.queryOptions({ input: { id: 1 } }));
    await captureFailure(
      server.query({
        ...rpc.profile.read.queryOptions({ input: { id: 0 } }),
        retry: false,
      })
    );
    server.setQueryData(["unregistered"], 1);

    const state = await dehydrateQueries(server, registry);
    expect(state.mutations).toStrictEqual([]);
    expect(state.queries).toHaveLength(1);

    expect(Schema.is(Schema.Json)(state.queries[0]?.state.data)).toBe(true);
    const browser = new QueryClient();
    await hydrateQueries(browser, registry, structuredClone(state));

    const cached = browser.getQueryData(
      rpc.profile.read.queryKey({ input: { id: 1 } })
    );

    expect(cached).toBeInstanceOf(Profile);
    expect(cached?.summary()).toBe("Ada 1: 10 credits");
  });

  it("ignores the QueryClient serializer defaults", async () => {
    const rpc = await makeTree();
    const registry = createContractHydrationRegistry(group);

    const broken = {
      dehydrate: { serializeData: () => "serialized" },
      hydrate: { deserializeData: () => "deserialized" },
    };

    const server = new QueryClient({ defaultOptions: broken });
    await server.query(rpc.profile.read.queryOptions({ input: { id: 2 } }));
    const state = await dehydrateQueries(server, registry);
    const browser = new QueryClient({ defaultOptions: broken });
    await hydrateQueries(browser, registry, structuredClone(state));

    const cached = browser.getQueryData(
      rpc.profile.read.queryKey({ input: { id: 2 } })
    );

    expect(cached).toBeInstanceOf(Profile);
  });

  it("rejects an unknown entry without changing the cache", async () => {
    const registry = createContractHydrationRegistry(group);
    const browser = new QueryClient();

    const state: DehydratedState = {
      mutations: [],
      queries: [
        {
          queryKey: ["unknown"],
          queryHash: '["unknown"]',
          state: {
            data: 1,
            dataUpdateCount: 1,
            dataUpdatedAt: 1,
            error: null,
            errorUpdateCount: 0,
            errorUpdatedAt: 0,
            fetchFailureCount: 0,
            fetchFailureReason: null,
            fetchMeta: null,
            isInvalidated: false,
            status: "success",
            fetchStatus: "idle",
          },
          dehydratedAt: 0,
        },
      ],
    };

    const error = await captureFailure(
      hydrateQueries(browser, registry, state)
    );

    expect(error).toBeInstanceOf(HydrationCodecError);
    expect(browser.getQueryCache().getAll()).toStrictEqual([]);
  });
});
