import type { QueryClient } from "@tanstack/query-core";
import type { RpcQueryUtils } from "@ueberbrot/effect-api-query";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

export const group = RpcGroup.make(
  Rpc.make("users.read", { success: Schema.Int }),
  Rpc.make("users.nested.read", { success: Schema.Int }),
  Rpc.make("users.watch", { success: Schema.Int, stream: true })
);

export type DashboardRpc = RpcQueryUtils<typeof group, readonly ["dashboard"]>;

export type DashboardClient = QueryClient;
