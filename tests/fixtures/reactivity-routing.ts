import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { createRpcQueryUtils } from "#effect-api-query";

import { group, makeClient } from "./effect-rpc";
import { makeReactivityTest } from "./reactivity";

export const Topic = Schema.Literals([
  "exact",
  "other",
  "userRecord",
  "groupName",
  "groupId",
  "foreignId",
  "groupRecord",
  "foreignRecord",
  "missing",
  "both",
]);

export const Delivery = Schema.Literals(["sync", "batch", "separate"]);

export const Routing = Schema.Struct({
  topics: Schema.Array(Topic).check(Schema.isMaxLength(8)),
  delivery: Delivery,
});

const messages = {
  exact: ["users:1"],
  other: ["users:2"],
  userRecord: { users: [1] },
  groupName: ["groups"],
  groupId: ["groups:1"],
  foreignId: ["groups:2"],
  groupRecord: { groups: [1] },
  foreignRecord: { groups: [2] },
  missing: ["missing"],
  both: { users: [1], groups: [1, 2] },
};

export const expectedRouting = ({ topics, delivery }: typeof Routing.Type) => {
  const count = (matches: readonly (typeof Topic.Type)[]) => {
    const matching = topics.filter((topic) => matches.includes(topic));

    return delivery === "separate"
      ? matching.length
      : Math.min(matching.length, 1);
  };

  const exact = count(["exact", "userRecord", "both"]);

  const groupMatches = count([
    "groupName",
    "groupId",
    "groupRecord",
    "foreignRecord",
    "both",
  ]);

  return {
    hits: { exact, group: groupMatches },
    invalidated: [
      exact > 0 || groupMatches > 0,
      groupMatches > 0,
      groupMatches > 0,
      false,
    ],
  };
};

export const makeRoutingTest = Effect.fnUntraced(function* makeRoutingTest() {
  const { queryClient, reactivity, bind } = yield* makeReactivityTest();
  const client = yield* makeClient();

  const current = createRpcQueryUtils(group, {
    client,
    keyPrefix: ["current"],
  });

  const other = createRpcQueryUtils(group, { client, keyPrefix: ["other"] });
  const user = { id: 1, locale: "en", name: "Ada" };
  const input = { id: user.id };
  const first = current.users.get.queryKey({ input });
  const sibling = current.users.get.queryKey({ input: { id: 2 } });
  const otherUser = other.users.get.queryKey({ input });
  const health = current.health.ping.queryKey();

  const seed = () => {
    queryClient.setQueryData(first, user);
    queryClient.setQueryData(sibling, { ...user, id: 2 });
    queryClient.setQueryData(otherUser, user);
    queryClient.setQueryData(health, null);
  };

  seed();
  const keys = { groups: [1] };
  const empty = {};
  Reflect.set(keys, "missing", undefined);
  Reflect.set(empty, "missing", undefined);
  const hits = { exact: 0, group: 0 };

  const count = (name: keyof typeof hits) => () => {
    hits[name] += 1;

    return true;
  };

  const unused = other.queryFilter({ refetchType: "none" });

  const bridge = yield* bind([
    {
      keys: ["users:1"],
      filter: current.users.get.queryFilter({
        view: "query",
        input,
        refetchType: "none",
        predicate: count("exact"),
      }),
    },
    {
      keys,
      filter: [
        current.users.queryFilter({ refetchType: "none" }),
        current.health.queryFilter({
          refetchType: "none",
          predicate: count("group"),
        }),
      ],
    },
    { keys: empty, filter: unused },
    { keys: [], filter: unused },
  ]);

  const invalidated = () =>
    [first, sibling, health, otherUser].map(
      (key) => queryClient.getQueryState(key)?.isInvalidated
    );

  return { reactivity, flush: bridge.flush, hits, invalidated, seed };
});

export const observeRouting = Effect.fnUntraced(function* observeRouting({
  topics,
  delivery,
}: typeof Routing.Type) {
  const { reactivity, flush, hits, invalidated } = yield* makeRoutingTest();

  const send = Effect.gen(function* deliver() {
    for (const topic of topics) {
      yield* reactivity.invalidate(messages[topic]);

      if (delivery === "separate") {
        yield* Effect.promise(async () => {
          await Promise.resolve();
        });
      }
    }
  });

  yield* delivery === "batch" ? reactivity.withBatch(send) : send;
  yield* flush;

  return { hits, invalidated: invalidated() };
});
