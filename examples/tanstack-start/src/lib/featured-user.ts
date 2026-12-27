import type { ExampleRpcQueryUtils } from "./application.ts";

export const featuredUserOptions = (rpcQuery: ExampleRpcQueryUtils) =>
  rpcQuery.users.get.queryOptions({ input: { id: 1 } });
