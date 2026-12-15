import * as Predicate from "effect/Predicate";
import * as Rpc from "effect/rpc/Rpc";
import type * as RpcGroup from "effect/rpc/RpcGroup";

export interface RpcContractOperation {
  readonly tag: string;
  readonly path: readonly string[];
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
    if (!Rpc.isRpc(rpc)) {
      throw new TypeError("Expected an Effect RPC declaration");
    }

    const tag: unknown = rpc._tag;

    if (!Predicate.isString(tag)) {
      throw new TypeError("Expected an Effect RPC declaration");
    }

    return { tag, path: tag.split("."), rpc };
  });
