import { http, queryClient } from "./docs-http-quick-start-api.ts";

const user = await queryClient.query(
  http.users.get.queryOptions({
    input: { params: { id: 1 }, query: { locale: "en" } },
  })
);
console.log(user.name);
