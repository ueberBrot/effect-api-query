import { QueryClient } from "@tanstack/query-core";
import { createRpcQueryUtils } from "@ueberbrot/effect-api-query";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import type { RpcClient } from "effect/rpc";

const User = Schema.Struct({ id: Schema.Int, name: Schema.String });
const usersRpc = RpcGroup.make(
  Rpc.make("users.get", { payload: { id: Schema.Int }, success: User }),
  Rpc.make("users.rename", {
    payload: { id: Schema.Int, name: Schema.String },
    success: User,
  })
);

declare const client: RpcClient.RpcClient.Flat<RpcGroup.Rpcs<typeof usersRpc>>;
const rpc = createRpcQueryUtils(usersRpc, { client });
const queryClient = new QueryClient();

const renameUser = (id: number) => {
  const queryKey = rpc.users.get.queryKey({ input: { id } });
  return rpc.users.rename.mutationOptions({
    scope: { id: `users.rename:${id}` },
    onMutate: async ({ name }) => {
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData(queryKey);
      if (previous !== undefined) {
        queryClient.setQueryData(queryKey, { ...previous, name });
      }
      return { previous };
    },
    onError: (_error, _variables, context) => {
      if (context?.previous !== undefined) {
        queryClient.setQueryData(queryKey, context.previous);
      }
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });
};

void renameUser;
