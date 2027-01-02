import type { QueryClient, QueryKey } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

import {
  HydrationCodecError,
  createContractHydrationRegistry,
  createRpcQueryUtils,
  hydrateQueries,
} from "#effect-api-query";
import {
  createHydrationRegistry,
  queryViewCodec,
} from "#effect-api-query/advanced";

import { Profile } from "../types/docs-hydration-rich";
import { captureFailure } from "./async";
import { makeUnusedRpcClient } from "./effect-rpc";
import { encodeSnapshot } from "./hydration";
import { makeHydrationClients } from "./query-cache";

export const profileGroup = RpcGroup.make(
  Rpc.make("profile.read", {
    payload: { id: Schema.Int },
    success: Profile,
    error: Schema.String,
  })
);

export const makeProfileRegistry = () =>
  createContractHydrationRegistry(profileGroup);

export const profile = (id: number) =>
  new Profile({
    name: `Ada ${id}`,
    credits: id === 1 ? 10n : 9_007_199_254_740_993n + BigInt(id),
    avatar: new Uint8Array([id, 128, 255]),
  });

export const profileTree = createRpcQueryUtils(profileGroup, {
  client: makeUnusedRpcClient(profileGroup),
});

export const profileScope = ["custom", { region: "eu", id: 1 }] as const;
export const reorderedScope = ["custom", { id: 1, region: "eu" }] as const;

export const customProfileCodec = (path: QueryKey = profileScope) =>
  queryViewCodec(
    { ...profileTree.profile.read, key: () => path },
    "query",
    Profile
  );

export const seedPausedMutation = (client: QueryClient) => {
  client.getMutationCache().build(client, {}).state.isPaused = true;
};

export const snapshotDefaults = {
  dehydrate: {
    serializeData: () => "serialized",
    shouldDehydrateMutation: () => true,
    shouldDehydrateQuery: () => true,
  },
  hydrate: { deserializeData: () => "deserialized" },
};

export const SnapshotState = Schema.Literals([
  "ready",
  "foreign",
  "fetching",
  "paused",
  "pending",
  "failed",
  "retry",
]);

export const Transfer = Schema.Struct({
  entries: Schema.Array(SnapshotState).check(Schema.isMaxLength(8)),
  fault: Schema.Literals(["none", "unknown", "pending", "promise", "invalid"]),
});

const profiles = (entries: (typeof Transfer.Type)["entries"]) => {
  const states: (typeof SnapshotState.Type)[] = ["ready", ...entries, "ready"];

  return states.map((state, index) => ({
    state,
    id: index + 1,
  }));
};

export const profileFields = ({ name, credits, avatar }: Profile) => ({
  name,
  credits,
  avatar: [...avatar],
});

export const restoredProfile = (value: Profile) => {
  if (!(value instanceof Profile) || !(value.avatar instanceof Uint8Array)) {
    throw new TypeError("Expected a restored Profile with binary avatar");
  }

  return profileFields(value);
};

export const profileWire = ({
  name,
  credits,
  avatar,
}: ReturnType<typeof profileFields>) => ({
  name,
  credits: String(credits),
  avatar: Buffer.from(avatar).toString("base64"),
});

export const expectedTransfer = ({ entries, fault }: typeof Transfer.Type) => {
  const ready = profiles(entries)
    .filter(({ state }) => state === "ready")
    .map(({ id }) => profileFields(profile(id)));

  const outcome = {
    none: "ok",
    unknown: "UnknownQuery",
    pending: "UnsettledQuery",
    promise: "UnsettledQuery",
    invalid: "SchemaError",
  }[fault];

  return {
    mutations: 0,
    wire: ready.map(profileWire),
    outcome,
    cached: fault === "none" ? ready : [profileFields(profile(99))],
    size: fault === "none" ? ready.length : 1,
    changed: fault === "none",
  };
};

export const observeTransfer = Effect.fnUntraced(function* observeTransfer({
  entries,
  fault,
}: typeof Transfer.Type) {
  const { server, browser } = yield* makeHydrationClients({
    defaultOptions: snapshotDefaults,
  });

  seedPausedMutation(server);

  const keys = profiles(entries).map(({ state, id }) => {
    const key = profileTree.profile.read.queryKey({ input: { id } });

    const query = server
      .getQueryCache()
      .build(server, { queryKey: state === "foreign" ? ["foreign", id] : key });

    query.setData(profile(id), { manual: true, updatedAt: 10 });

    if (state === "fetching" || state === "paused") {
      query.setState({ fetchStatus: state });
    } else if (state === "pending") {
      query.setState({ status: "pending", data: undefined });
    } else if (state === "failed") {
      query.setState({ status: "error", error: new Error("offline") });
    } else if (state === "retry") {
      query.setState({
        fetchFailureReason: new Error("offline"),
        fetchFailureCount: 1,
      });
    }

    return key;
  });

  const [first] = keys;
  const registry = createHydrationRegistry([makeProfileRegistry()]);
  const state = yield* encodeSnapshot(registry, server);
  const wire = state.queries.map((query) => query.state.data);
  const last = state.queries.at(-1);

  if (first === undefined || last === undefined) {
    throw new Error("Expected a profile snapshot");
  }

  browser.setQueryData(first, profile(99), { updatedAt: 1 });

  if (fault === "unknown") {
    last.queryKey = ["unknown"];
  } else if (fault === "pending") {
    last.state.status = "pending";
  } else if (fault === "promise") {
    last.promise = Promise.resolve(last.state.data);
  } else if (fault === "invalid") {
    last.state.data = "not a profile";
  }

  let changed = false;

  const stop = browser.getQueryCache().subscribe(() => {
    changed = true;
  });

  const result = yield* Effect.promise(
    async () => await captureFailure(hydrateQueries(browser, registry, state))
  );

  stop();

  const cached = keys.flatMap((key) => {
    const value = browser.getQueryData(key);

    if (value === undefined) {
      return [];
    }

    return [restoredProfile(value)];
  });

  let outcome = "ok";

  if (result instanceof HydrationCodecError) {
    outcome = result.code;
  } else if (Schema.isSchemaError(result)) {
    outcome = "SchemaError";
  } else if (result !== undefined) {
    throw new Error("Unexpected hydration failure", { cause: result });
  }

  return {
    mutations: state.mutations.length,
    wire,
    outcome,
    cached,
    size: browser.getQueryCache().getAll().length,
    changed,
  };
});
