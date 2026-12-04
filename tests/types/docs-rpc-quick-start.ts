import { queryClient, rpc } from "./docs-rpc-quick-start-api.ts";

const user = await queryClient.query(
  rpc.users.get.queryOptions({ input: { id: 1 } })
);
console.log(user.name);
