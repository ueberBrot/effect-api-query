import type * as Rpc from "effect/rpc/Rpc";
import type * as RpcClient from "effect/rpc/RpcClient";
import type * as RpcGroup from "effect/rpc/RpcGroup";

export const fakeFlatClient = <Rpcs extends Rpc.Any>(
  _group: RpcGroup.RpcGroup<Rpcs>,
  // oxlint-disable-next-line anti-slop/no-unknown-returns -- A fake client returns whatever the test streams.
  respond: () => unknown
): RpcClient.RpcClient.Flat<Rpcs> => {
  function client<
    const Tag extends Rpcs["_tag"],
    const AsQueue extends boolean = false,
    const Discard = false,
  >(
    tag: Tag,
    payload: Rpc.PayloadConstructor<Rpc.ExtractTag<Rpcs, Tag>>,
    options?: RpcClient.RpcClient.Options<
      Rpc.ExtractTag<Rpcs, Tag>,
      AsQueue,
      Discard
    >
  ): RpcClient.RpcClient.Result<
    Rpc.ExtractTag<Rpcs, Tag>,
    never,
    AsQueue,
    Discard
  >;
  // oxlint-disable-next-line anti-slop/no-unknown-returns -- An overload implementation returns every overload's result.
  function client(): unknown {
    return respond();
  }

  return client;
};
