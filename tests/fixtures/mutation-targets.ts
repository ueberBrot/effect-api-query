import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { configureUtils } from "#effect-api-query";
import type { InvalidationTarget } from "#effect-api-query";

import { makeMutationApp, rename } from "./mutation-invalidation";

export const Scope = Schema.Literals(["tree", "branch", "leaf"]);

export const Target = Schema.Literals([
  "all",
  "users",
  "get",
  "streams",
  "live",
  "one",
  "audit",
  "native",
  "several",
  "off",
  "inherit",
]);

export const Rules = Schema.Array(
  Schema.Struct({ scope: Scope, target: Target })
).check(Schema.isMaxLength(6));

const effects = {
  all: ["first", "second", "audit", "live", "streamed"],
  users: ["first", "second", "live", "streamed"],
  get: ["first", "second"],
  streams: ["live", "streamed"],
  live: ["live"],
  one: ["first"],
  audit: ["audit"],
  native: ["second"],
  several: ["first", "audit"],
  off: [],
  inherit: [],
};

export const expectedTargets = (rules: typeof Rules.Type) => {
  const last = new Map(
    rules
      .filter(({ target }) => target !== "inherit")
      .map(({ scope, target }) => [scope, target])
  );

  const winner =
    last.get("leaf") ?? last.get("branch") ?? last.get("tree") ?? "off";

  return {
    results: [rename, rename],
    detached: [],
    invalidated: effects[winner],
  };
};

export const observeTargets = Effect.fnUntraced(function* observeTargets(
  rules: typeof Rules.Type
) {
  const { rpc, other, queryClient, mutate, second, invalidated } =
    yield* makeMutationApp();

  const input = { id: 1 };
  const user = { ...input, name: "Ada" };
  const foreign = other.users.get.queryKey({ input });
  const live = rpc.users.watch.liveKey();
  const streamed = rpc.users.watch.streamedKey({ maxChunks: 3 });
  queryClient.setQueryData(foreign, user);
  queryClient.setQueryData(live, user);
  queryClient.setQueryData(streamed, [user]);

  const one = rpc.users.get.queryFilter({ view: "query", input, exact: true });

  const targets: Record<typeof Target.Type, InvalidationTarget[]> = {
    all: [rpc],
    users: [rpc.users],
    get: [rpc.users.get],
    streams: [rpc.users.watch],
    live: [rpc.users.queryFilter({ view: "live" })],
    one: [one],
    audit: [rpc.audit.list],
    native: [{ queryKey: second, exact: true, refetchType: "none" }],
    several: [one, rpc.audit],
    off: [],
    inherit: [],
  };

  let configured = rpc;

  for (const { scope, target } of rules) {
    const chosen = [...targets[target]];

    const entry = {
      mutation: {
        retry: false,
        ...(target !== "inherit" && { invalidates: chosen }),
      },
    };

    if (scope === "tree") {
      configured = configureUtils(configured, entry);
    } else if (scope === "branch") {
      configured = configureUtils(configured, { paths: { users: entry } });
    } else {
      configured = configureUtils(configured, {
        paths: { "users.rename": entry },
      });
    }

    chosen.length = 0;
  }

  const leaf = configured.users.rename;
  const inspect = () => invalidated({ live, streamed, foreign });

  const direct = yield* Effect.promise(
    async () => await leaf.mutationOptions().mutationFn(rename)
  );

  const detached = inspect();
  const success = yield* mutate(leaf);

  return { results: [direct, success], detached, invalidated: inspect() };
});
