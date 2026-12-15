import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

import { createRpcQueryUtils } from "#effect-api-query";
import { viewPrefix } from "#effect-api-query/advanced";

import { makeRpcTestClient } from "../fixtures/effect-rpc";
import { makeQueryClient } from "../fixtures/query-cache";

it.effect(
  "invalidates every ordinary input while keeping infinite data fresh",
  () =>
    Effect.gen(function* invalidatesOrdinaryViewPrefix() {
      const group = RpcGroup.make(
        Rpc.make("users.read", {
          payload: { id: Schema.Int },
          success: Schema.String,
        })
      );

      const client = yield* makeRpcTestClient(group, {
        "users.read": () => Effect.succeed("Ada"),
      });

      const utils = createRpcQueryUtils(group, {
        client,
        keyPrefix: ["view-prefix"],
      });

      const queryClient = yield* makeQueryClient();
      const first = utils.users.read.queryKey({ input: { id: 1 } });
      const second = utils.users.read.queryKey({ input: { id: 2 } });
      const paged = utils.users.read.infiniteKey({ input: { id: 1 } });
      queryClient.setQueryData(first, "Ada");
      queryClient.setQueryData(second, "Grace");
      queryClient.setQueryData(paged, { pages: ["Ada"], pageParams: [1] });
      const prefix = viewPrefix(utils.users.read, "query");
      yield* Effect.promise(async () => {
        await queryClient.invalidateQueries({ queryKey: prefix });
      });
      expect(queryClient.getQueryState(first)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(second)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(paged)?.isInvalidated).toBe(false);
      queryClient.setQueryDefaults(prefix, { staleTime: 60_000 });
      expect(queryClient.getQueryDefaults(first).staleTime).toBe(60_000);
      expect(queryClient.getQueryDefaults(paged).staleTime).toBeUndefined();
    })
);
