import type { QueryClient } from "@tanstack/query-core";
import {
  configureUtils,
  createRpcQueryUtils,
} from "@ueberbrot/effect-api-query";
import type { EffectRpcQueryError } from "@ueberbrot/effect-api-query";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import type { RpcClient } from "effect/rpc";

import { shareSnapshot, Snapshot } from "./docs-structural-sharing";

const group = RpcGroup.make(
  Rpc.make("read", { success: Snapshot, error: Schema.Literal("missing") })
);

function readingQueries<E>(
  client: RpcClient.RpcClient.Flat<RpcGroup.Rpcs<typeof group>, E>,
  queryClient: QueryClient
) {
  const rpc = createRpcQueryUtils<typeof group, readonly ["readings"], E>(
    group,
    {
      client,
      keyPrefix: ["readings"],
    }
  );
  const read = configureUtils(rpc.read, {
    query: { structuralSharing: shareSnapshot },
  });
  const options = read.queryOptions({ select: (data) => data.readings.length });
  read.queryOptions({
    retry: (_count, error) => {
      error satisfies EffectRpcQueryError<"missing" | E>;
      return false;
    },
  });
  queryClient.getQueryData(options.queryKey)?.revision satisfies
    | number
    | undefined;
  queryClient.setQueryData(options.queryKey, {
    // @ts-expect-error A sharing function preserves the declared cached data.
    revision: "wrong",
    readings: [],
  });
  return read;
}
