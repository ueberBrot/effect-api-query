import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import {
  createHttpApiQueryUtils,
  retryExecutionError,
} from "@ueberbrot/effect-api-query";
import { FetchHttpClient } from "effect/http";

import { AppApi } from "./docs-readme-http-contract.ts";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: retryExecutionError() } },
});
const http = createHttpApiQueryUtils(AppApi, {
  baseUrl: "http://localhost:3000",
  layer: FetchHttpClient.layer,
});

const UserName = ({ id }: { readonly id: number }) => {
  const user = useQuery(
    http.users.get.queryOptions({ input: { params: { id } } })
  );
  return <p>{user.data?.name ?? "Loading…"}</p>;
};

const App = () => (
  <QueryClientProvider client={queryClient}>
    <UserName id={1} />
  </QueryClientProvider>
);

void App;
