import { describe, expect, it } from "@effect/vitest";
import { MutationObserver, noop, QueryObserver } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { makeRpcTestClient } from "../fixtures/effect-rpc";
import { makeRenames, usersRpc } from "../types/docs-optimistic-writes";

describe("optimistic writes recipe", () => {
  it.effect.prop(
    "ends at the server state after overlapping renames",
    { firstFails: Schema.Boolean, secondFails: Schema.Boolean },
    ({ firstFails, secondFails }) =>
      Effect.gen(function* overlappingRenames() {
        const failing = new Set([firstFails && 1, secondFails && 2]);

        const names = new Map([
          [1, "a0"],
          [2, "b0"],
        ]);

        const users = () => [...names].map(([id, name]) => ({ id, name }));

        const client = yield* makeRpcTestClient(usersRpc, {
          "users.get": ({ id }) =>
            Effect.sync(() => ({ id, name: names.get(id) ?? "" })),
          "users.list": () => Effect.sync(users),
          "users.rename": ({ id, name }) =>
            Effect.suspend(() => {
              if (failing.has(id)) {
                return Effect.die(new Error("rename failed"));
              }

              names.set(id, name);

              return Effect.succeed({ id, name });
            }),
        });

        const { queryClient, renameUser, rpc } = makeRenames(client);
        const list = rpc.users.list.queryOptions();
        const observer = new QueryObserver(queryClient, list);

        yield* Effect.acquireRelease(
          Effect.sync(() => observer.subscribe(noop)),
          (unsubscribe) => Effect.sync(unsubscribe)
        );
        yield* Effect.promise(async () => {
          await queryClient.query(list);

          const renames = [
            { id: 1, name: "a1" },
            { id: 2, name: "b1" },
          ].map(async (rename) => {
            await new MutationObserver(queryClient, renameUser(rename.id))
              .mutate(rename)
              .catch(noop);
          });

          await Promise.all(renames);
        });

        expect(queryClient.getQueryData(list.queryKey)).toStrictEqual(users());
      }),
    { arbitrary: { runs: 50 } }
  );
});
