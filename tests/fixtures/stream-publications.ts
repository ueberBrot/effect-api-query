import type { QueryClient } from "@tanstack/query-core";
import * as Schema from "effect/Schema";

export const RefetchMode = Schema.Literals(["reset", "append", "replace"]);

export const StreamSize = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 8 })
);

export const BatchSize = Schema.Union([
  StreamSize,
  Schema.Literals([10, "latest"]),
]);

export const recordPublications = (
  queryClient: QueryClient,
  onPublication?: () => void
) => {
  const publications: unknown[] = [];

  const stop = queryClient.getQueryCache().subscribe((event) => {
    if (
      event.type === "updated" &&
      event.action.type === "success" &&
      event.action.manual === true
    ) {
      publications.push(event.query.state.data);
      onPublication?.();
    }
  });

  return { publications, stop };
};
