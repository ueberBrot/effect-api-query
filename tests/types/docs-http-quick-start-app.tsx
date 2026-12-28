import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";

import { http, queryClient } from "./docs-http-quick-start-api.ts";

const User = ({ id }: { readonly id: number }) => {
  const user = useQuery(
    http.users.get.queryOptions({
      input: { params: { id }, query: { locale: "en" } },
    })
  );
  if (user.isPending) {
    return <p>Loading…</p>;
  }
  if (user.isError) {
    return <p role="alert">Could not load the user.</p>;
  }
  return <h1>{user.data.name}</h1>;
};

const OrderCount = ({ userId }: { readonly userId: number }) => {
  const orders = useQuery(
    http.orders.list.queryOptions({ input: { params: { userId } } })
  );
  if (orders.isPending) {
    return <p>Loading…</p>;
  }
  if (orders.isError) {
    return <p role="alert">Could not load the orders.</p>;
  }
  return <p>{orders.data.length} orders</p>;
};

const element = document.getElementById("root");
if (element === null) {
  throw new Error("Missing application root element");
}

createRoot(element).render(
  <QueryClientProvider client={queryClient}>
    <User id={1} />
    <OrderCount userId={1} />
  </QueryClientProvider>
);
