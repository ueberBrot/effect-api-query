import type { QueryClient } from "@tanstack/query-core";
import { createRpcQueryUtils } from "@ueberbrot/effect-api-query";
import {
  bindReactivityInvalidation,
  queryEffects,
  QueryClientService,
} from "@ueberbrot/effect-api-query/advanced";
import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import type * as RpcClient from "effect/rpc/RpcClient";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

export const directory = RpcGroup.make(
  Rpc.make("users.read", {
    payload: { id: Schema.Int },
    success: Schema.Struct({ id: Schema.Int, name: Schema.String }),
    error: Schema.Literal("missing"),
  })
);

export const directoryEffects = (
  client: RpcClient.RpcClient<RpcGroup.Rpcs<typeof directory>>,
  queryClient: QueryClient
) => {
  const rpc = createRpcQueryUtils(directory, {
    client,
    keyPrefix: ["directory"],
  });

  const renameFromEvent = Effect.fn("Directory.renameFromEvent")(
    function* renameFromEvent(id: number, name: string) {
      const options = rpc.users.read.queryOptions({
        input: { id },
      });

      const user = yield* queryEffects.query({
        ...options,
        staleTime: "static",
      });

      yield* queryEffects.setData(options.queryKey, { ...user, name });
      yield* queryEffects.cancel(
        rpc.users.read.queryFilter({ view: "query", input: { id } })
      );
      yield* queryEffects.invalidate(
        rpc.users.read.queryFilter({ view: "query", refetchType: "none" })
      );

      return yield* queryEffects.getData(options.queryKey);
    },
    Effect.provideService(QueryClientService, queryClient)
  );

  const bindUserRefresh = (id: number) =>
    bindReactivityInvalidation([
      {
        keys: [`users:${id}`],
        filter: rpc.users.read.queryFilter({ view: "query", input: { id } }),
      },
    ]).pipe(Effect.provideService(QueryClientService, queryClient));

  return { rpc, renameFromEvent, bindUserRefresh };
};
