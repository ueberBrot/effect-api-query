import { expect, it } from "@effect/vitest";
import { MutationObserver, QueryClient } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

import { configureUtils, createRpcQueryUtils } from "#effect-api-query";

import { makeRpcTestClient } from "../fixtures/effect-rpc";

it.effect(
  "shares mutation invalidation while call-site callbacks replace policy callbacks",
  () =>
    Effect.gen(function* replacesSharedMutationCallbacks() {
      const group = RpcGroup.make(
        Rpc.make("read", { success: Schema.Int }),
        Rpc.make("write", {
          payload: { value: Schema.Int },
          success: Schema.Int,
        })
      );

      let value = 1;

      const client = yield* makeRpcTestClient(group, {
        read: () => Effect.sync(() => value),
        write: ({ value: nextValue }) =>
          Effect.sync(() => {
            value = nextValue;

            return value;
          }),
      });

      const utils = createRpcQueryUtils(group, {
        client,
        keyPrefix: ["mutation-policy"],
      });

      const queryClient = new QueryClient();

      const read = configureUtils(utils.read, {
        query: {
          staleTime: Infinity,
        },
      }).queryOptions;

      const write = configureUtils(utils.write, {
        mutation: {
          onSuccess: async (_data, _variables, _result, context) => {
            await context.client.invalidateQueries({
              queryKey: utils.read.key(),
            });
          },
        },
      }).mutationOptions;

      yield* Effect.promise(async () => await queryClient.query(read()));
      const shared = new MutationObserver(queryClient, write());
      expect(
        yield* Effect.promise(async () => await shared.mutate({ value: 2 }))
      ).toBe(2);
      expect(
        yield* Effect.promise(async () => await queryClient.query(read()))
      ).toBe(2);
      let optimisticResult: number | undefined;

      const local = new MutationObserver(
        queryClient,
        write({
          onMutate: (variables) => ({ previous: variables.value - 1 }),
          onSuccess: (_data, _variables, result) => {
            optimisticResult = result.previous;
          },
        })
      );

      expect(
        yield* Effect.promise(async () => await local.mutate({ value: 3 }))
      ).toBe(3);
      expect(optimisticResult).toBe(2);
      expect(
        yield* Effect.promise(async () => await queryClient.query(read()))
      ).toBe(2);
    })
);
