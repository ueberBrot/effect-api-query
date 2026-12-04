import { QueryCache } from "@tanstack/query-core";
import type { QueryKey } from "@tanstack/query-core";
import {
  configureUtils,
  createRpcQueryUtils,
} from "@ueberbrot/effect-api-query";
import { createQueryFilter } from "@ueberbrot/effect-api-query/advanced";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import type { RpcClient } from "effect/rpc";

const group = RpcGroup.make(
  Rpc.make("read", { payload: { id: Schema.Int }, success: Schema.String }),
  Rpc.make("watch", { success: Schema.String, stream: true })
);
declare const client: RpcClient.RpcClient.Flat<RpcGroup.Rpcs<typeof group>>;
const rpc = createRpcQueryUtils(group, { client, keyPrefix: ["filters"] });
const byId = createQueryFilter(rpc.read, "query", (id: number) => ({ id }));
byId(1, {
  stale: true,
  predicate: (query) => query.state.status === "success",
});
rpc.watch.queryFilter({ view: "streamed", fetchStatus: "fetching" });
rpc.watch.queryFilter({
  view: "streamed",
  maxChunks: 3,
  refetchMode: "append",
});
configureUtils(rpc, {
  paths: { watch: { streamed: { maxChunks: 3 } } },
}).watch.queryFilter({ view: "streamed", refetchMode: "append" });
// @ts-expect-error The projection determines the filter input.
byId("1");
// @ts-expect-error Generated filters retain their own key identity.
byId(1, { queryKey: ["other"] });
// @ts-expect-error Unary leaves have no live representation.
createQueryFilter(rpc.read, "live", () => null);
// @ts-expect-error Streaming leaves have no ordinary query view.
createQueryFilter(rpc.watch, "query", () => null);
// @ts-expect-error Projections must return strict JSON types.
createQueryFilter(rpc.read, "query", (id: number) => ({ id: BigInt(id) }));

const contextual = createQueryFilter(rpc.read, "query", ({ id }) => {
  id satisfies number;
  // @ts-expect-error Contextual filter input retains the leaf's numeric field.
  id satisfies string;
  return { id };
});
const filter = contextual({ id: 1 });
filter.queryKey satisfies QueryKey;
const cache = new QueryCache();
cache.find({ ...filter, exact: false });
cache.find(rpc.read.queryFilter({ view: "query", input: { id: 1 } }));
cache.find(rpc.read.queryFilter());
cache.find(rpc.queryFilter({ view: "metadata" }));

type AcceptsFilter<Builder, Options> = Builder extends (
  options: infer Argument
) => unknown
  ? Options extends Argument
    ? true
    : false
  : false;

false satisfies AcceptsFilter<
  typeof rpc.read.queryFilter,
  { input: { id: 1 } }
>;
false satisfies AcceptsFilter<
  typeof rpc.read.queryFilter,
  { view: "streamed" }
>;
false satisfies AcceptsFilter<
  typeof rpc.queryFilter,
  { view: "query"; input: { id: 1 } }
>;
false satisfies AcceptsFilter<
  typeof rpc.watch.queryFilter,
  { view: "live"; input: undefined }
>;
false satisfies AcceptsFilter<
  typeof rpc.watch.queryFilter,
  { view: "streamed"; refetchMode: "append" }
>;
false satisfies 2 extends Parameters<typeof createQueryFilter>["length"]
  ? true
  : false;
false satisfies "createBranchQueryFilter" extends keyof typeof import("@ueberbrot/effect-api-query")
  ? true
  : false;
