import { QueryClient } from "@tanstack/query-core";
import type { QueryKey } from "@tanstack/query-core";
import { createRpcQueryUtils } from "@ueberbrot/effect-api-query";
import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";

import type { ViteReactApplication } from "../../examples/vite-react/src/lib/application.ts";
import { AppRpcs } from "./docs-rpc-quick-start-contract.ts";

const protocol = RpcClient.layerProtocolHttp({
  url: "http://localhost:3000/rpc",
}).pipe(Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer]));
const queryClient = new QueryClient();

declare const showTree: (rpc: ReturnType<typeof makeRpc>) => void;

let generation = 0;

const makeRpc = (tenantId: string) =>
  createRpcQueryUtils(AppRpcs, {
    layer: protocol,
    keyPrefix: ["tenant", tenantId, (generation += 1)],
  });

let current = makeRpc("acme");

const mutationsSettled = async (mutationKey: QueryKey) => {
  const mutations = queryClient.getMutationCache();
  while (queryClient.isMutating({ mutationKey }) > 0) {
    await new Promise<void>((resolve) => {
      const unsubscribe = mutations.subscribe(() => {
        unsubscribe();
        resolve();
      });
    });
  }
};

const switchTenant = async (tenantId: string) => {
  const previous = current;
  current = makeRpc(tenantId);
  showTree(current);
  await mutationsSettled(previous.key());
  await previous.dispose();
  queryClient.removeQueries({ queryKey: previous.key() });
};

declare const application: ViteReactApplication;

const showOwner = () => {
  const owner = application;
  const { queryClient, rpcQuery: rpc, httpQuery: http } = owner;

  const invalidateUsers = async () => {
    if (!owner.isActive()) {
      return;
    }
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: rpc.users.key() }),
      queryClient.invalidateQueries({ queryKey: http.users.key() }),
    ]);
  };

  const createUser = owner.trackMutationOptions(
    rpc.users.create.mutationOptions({
      onSuccess: async (user) => {
        if (!owner.isActive()) {
          return;
        }
        queryClient.setQueryData(
          rpc.users.get.queryKey({
            input: { id: user.id, locale: user.locale },
          }),
          user
        );
        await invalidateUsers();
      },
      onSettled: invalidateUsers,
    })
  );
  return createUser;
};

void switchTenant;
void showOwner;
