// fallow-ignore-file unused-export
import { createRpcQueryUtils } from "@ueberbrot/effect-api-query";
import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";

import { rpc } from "./docs-rpc-quick-start-api.ts";
import { AppRpcs } from "./docs-rpc-quick-start-contract.ts";

declare global {
  interface ImportMeta {
    readonly hot?: {
      readonly dispose: (callback: () => Promise<void>) => void;
    };
  }
}

const protocol = RpcClient.layerProtocolHttp({
  url: "http://localhost:3000/rpc",
}).pipe(Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer]));

export const printUser = async (id: number) => {
  await using rpc = createRpcQueryUtils(AppRpcs, { layer: protocol });
  const user = await rpc.users.get.call({ input: { id } });
  console.log(user.name);
};

if (import.meta.hot) {
  import.meta.hot.dispose(() => rpc.dispose());
}

export const shutDown = async () => {
  await rpc.dispose({ timeoutMs: 5000 });
};
