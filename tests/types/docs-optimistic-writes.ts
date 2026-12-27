import { QueryClient } from "@tanstack/query-core";
import { createRpcQueryUtils } from "@ueberbrot/effect-api-query";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import type { RpcClient } from "effect/rpc";

const User = Schema.Struct({ id: Schema.Int, name: Schema.String });
export const usersRpc = RpcGroup.make(
  Rpc.make("users.get", { payload: { id: Schema.Int }, success: User }),
  Rpc.make("users.list", { success: Schema.Array(User) }),
  Rpc.make("users.rename", {
    payload: { id: Schema.Int, name: Schema.String },
    success: User,
  })
);

export const makeRenames = (
  client: RpcClient.RpcClient.Flat<RpcGroup.Rpcs<typeof usersRpc>>
) => {
  const rpc = createRpcQueryUtils(usersRpc, { client });
  const queryClient = new QueryClient();

  const renameUser = (id: number) => {
    const userKey = rpc.users.get.queryKey({ input: { id } });
    const listKey = rpc.users.list.queryKey();
    const mutationKey = rpc.users.rename.mutationKey();
    const isLastWrite = () => queryClient.isMutating({ mutationKey }) === 1;
    return rpc.users.rename.mutationOptions({
      scope: { id: "users.rename" },
      onMutate: async ({ name }) => {
        await Promise.all([
          queryClient.cancelQueries({ queryKey: userKey }),
          queryClient.cancelQueries({ queryKey: listKey }),
        ]);
        const user = queryClient.getQueryData(userKey);
        const list = queryClient.getQueryData(listKey);
        queryClient.setQueryData(
          userKey,
          (current) => current && { ...current, name }
        );
        queryClient.setQueryData(listKey, (users) =>
          users?.map((entry) => (entry.id === id ? { ...entry, name } : entry))
        );
        return { user, list };
      },
      onError: (_error, _variables, saved) => {
        if (isLastWrite()) {
          queryClient.setQueryData(userKey, saved?.user);
          queryClient.setQueryData(listKey, saved?.list);
        }
      },
      onSettled: async () => {
        if (isLastWrite()) {
          await queryClient.invalidateQueries(rpc.users.queryFilter());
        }
      },
    });
  };

  return { queryClient, renameUser, rpc };
};
