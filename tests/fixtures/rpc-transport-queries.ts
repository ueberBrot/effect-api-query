import { QueryClient } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import type * as RpcClient from "effect/rpc/RpcClient";
import type * as RpcClientError from "effect/rpc/RpcClientError";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import { createRpcQueryUtils } from "#effect-api-query";

import { makeQueryClient } from "./query-cache.ts";

export const transportGroup = RpcGroup.make(
  Rpc.make("values.read", { payload: { id: Schema.Int }, success: Schema.Int })
);

export const sharedStreamGroup = RpcGroup.make(
  Rpc.make("burst", { success: Schema.Int, stream: true }),
  Rpc.make("read", { success: Schema.Int })
);

export const startSharedTransportQuery = Effect.fnUntraced(
  function* startSharedTransportQuery(
    client: RpcClient.RpcClient.Flat<
      RpcGroup.Rpcs<typeof sharedStreamGroup>,
      RpcClientError.RpcClientError
    >,
    clientScope: Scope.Scope
  ) {
    const queryClient = new QueryClient();
    yield* Scope.addFinalizer(
      clientScope,
      Effect.promise(async () => {
        await queryClient.cancelQueries();
        queryClient.clear();
      })
    );

    const utils = createRpcQueryUtils(sharedStreamGroup, {
      client,
      keyPrefix: ["shared-transport"],
    });

    const unary = yield* Effect.forkIn(
      Effect.promise(
        async () =>
          await queryClient.query(utils.read.queryOptions({ retry: false }))
      ).pipe(Effect.exit),
      clientScope
    );

    return { queryClient, unary };
  }
);

export const queryTransportCalls = Effect.fnUntraced(
  function* queryTransportCalls(
    client: RpcClient.RpcClient.Flat<
      RpcGroup.Rpcs<typeof transportGroup>,
      RpcClientError.RpcClientError
    >,
    count: number
  ) {
    const queryClient = yield* makeQueryClient();

    const utils = createRpcQueryUtils(transportGroup, {
      client,
      keyPrefix: ["overhead"],
    });

    const values = yield* Effect.promise(
      async () =>
        await Promise.all(
          Array.from(
            { length: count },
            async (_unused, id) =>
              await queryClient.query(
                utils.values.read.queryOptions({ input: { id }, retry: false })
              )
          )
        )
    );

    return {
      values,
      cacheEntries: queryClient.getQueryCache().getAll().length,
    };
  }
);
