import { afterAll, describe, expect, it } from "@effect/vitest";
import { QueryClient, dehydrate } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import {
  HydrationCodecError,
  createRpcQueryUtils,
  dehydrateQueries,
  hydrateQueries,
} from "#effect-api-query";

import { captureFailure } from "../fixtures/async";
import { makeRpcTestClient } from "../fixtures/effect-rpc";
import {
  profileGroup as group,
  makeProfileRegistry,
  profile,
  Transfer,
  expectedTransfer,
  observeTransfer,
  snapshotDefaults,
  seedPausedMutation,
} from "../fixtures/profile-snapshot";
import { Profile } from "../types/docs-hydration-rich";

it.effect.prop(
  "transfers settled profiles in one step or leaves the browser untouched",
  Transfer.fields,
  (scenario) =>
    Effect.gen(function* transferProfiles() {
      expect(yield* observeTransfer(scenario)).toStrictEqual(
        expectedTransfer(scenario)
      );
    }),
  { arbitrary: { runs: 50 } }
);

const registry = makeProfileRegistry();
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
    const server = new QueryClient();
    await server.query(rpc.profile.read.queryOptions({ input: { id: 1 } }));
    await captureFailure(
      server.query({
        ...rpc.profile.read.queryOptions({ input: { id: 0 } }),
        retry: false,
      })
    );
    server.setQueryData(["unregistered"], 1);
    seedPausedMutation(server);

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

    const server = new QueryClient({ defaultOptions: snapshotDefaults });
    await server.query(rpc.profile.read.queryOptions({ input: { id: 2 } }));
    const state = await dehydrateQueries(server, registry);
    const browser = new QueryClient({ defaultOptions: snapshotDefaults });
    await hydrateQueries(browser, registry, structuredClone(state));

    const cached = browser.getQueryData(
      rpc.profile.read.queryKey({ input: { id: 2 } })
    );

    expect(cached).toBeInstanceOf(Profile);
  });

  it("rejects an unknown entry without changing the cache", async () => {
    const browser = new QueryClient();
    const server = new QueryClient();
    server.setQueryData(["unknown"], 1);

    const error = await captureFailure(
      hydrateQueries(browser, registry, dehydrate(server))
    );

    expect(error).toBeInstanceOf(HydrationCodecError);
    expect(browser.getQueryCache().getAll()).toStrictEqual([]);
  });
});
