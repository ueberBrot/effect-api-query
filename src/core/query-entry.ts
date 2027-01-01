import type { QueryFunctionContext } from "@tanstack/query-core";

export const findQuery = <Data>({ client, queryKey }: QueryFunctionContext) => {
  const { queryHash, structuralSharing } = client.defaultQueryOptions({
    queryKey,
  });

  return {
    query: client.getQueryCache().get<Data>(queryHash),
    structuralSharing,
  };
};
