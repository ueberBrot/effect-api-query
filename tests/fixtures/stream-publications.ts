import type { QueryClient } from "@tanstack/query-core";
import * as Schema from "effect/Schema";

export const RefetchMode = Schema.Literals(["reset", "append", "replace"]);

export const StreamSize = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 8 })
);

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
