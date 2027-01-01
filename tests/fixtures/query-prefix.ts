import * as Schema from "effect/Schema";

export const View = Schema.Literals([
  "query",
  "metadata",
  "infinite",
  "live",
  "streamed",
]);

export const trailingSlots = {
  query: 1,
  metadata: 1,
  infinite: 1,
  live: 2,
  streamed: 2,
} satisfies Record<typeof View.Type, number>;
