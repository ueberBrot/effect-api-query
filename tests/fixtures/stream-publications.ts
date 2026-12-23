import type { QueryClient } from "@tanstack/query-core";

export const recordPublications = (queryClient: QueryClient) => {
  const publications: unknown[] = [];

  const stop = queryClient.getQueryCache().subscribe((event) => {
    if (
      event.type === "updated" &&
      event.action.type === "success" &&
      event.action.manual === true
    ) {
      publications.push(event.query.state.data);
    }
  });

  return { publications, stop };
};
