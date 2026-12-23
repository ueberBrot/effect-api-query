import { QueryClient } from "@tanstack/query-core";
import type { RpcQueryUtils } from "@ueberbrot/effect-api-query";

const options = rpc.users.get.queryOptions({ input: { id: 7 } });

const before = await queryClient.query(options);
await queryClient.query(options);
const after = queryClient.getQueryData(options.queryKey);
// before === after when the second response is equal

const plainQueryClient = new QueryClient({
  defaultOptions: { queries: { structuralSharing: false } },
});

export { after, before, plainQueryClient };

declare const queryClient: QueryClient;
declare const rpc: RpcQueryUtils<
  typeof import("./docs-conditional-queries-contract.ts").AppRpcs
>;
