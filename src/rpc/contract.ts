import * as Predicate from "effect/Predicate";
import * as Rpc from "effect/rpc/Rpc";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as EffectString from "effect/String";

import type { OperationPath } from "../core/operation";

export interface RpcContractOperation {
  readonly tag: string;
  readonly path: OperationPath;
  readonly rpc: Rpc.AnyWithProps;
}

export const isRpcGroup = <Value>(
  value: Value
): value is Value & RpcGroup.RpcGroup<Rpc.Any> =>
  Predicate.hasProperty(value, "requests") && Predicate.isMap(value.requests);

export const rpcContractOperations = (
  group: RpcGroup.RpcGroup<Rpc.Any>
): readonly RpcContractOperation[] =>
  Array.from(group.requests.values(), (rpc) => {
    if (!Rpc.isRpc(rpc) || !Predicate.isString(rpc._tag)) {
      throw new TypeError("Expected an Effect RPC declaration");
    }

    return { tag: rpc._tag, path: EffectString.split(rpc._tag, "."), rpc };
  });
