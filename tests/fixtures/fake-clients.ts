import { Exit } from "effect";
import type { Effect } from "effect";
import type { Rpc, RpcClient, RpcGroup } from "effect/rpc";

import type { RunPromiseExit } from "../../src/index.ts";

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

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- The fake runner returns this value for every Effect.
export const fakeRunner = (value: unknown): RunPromiseExit => {
  function run<A, E>(
    effect: Effect.Effect<A, E>,
    options?: { readonly signal?: AbortSignal }
  ): Promise<Exit.Exit<A, E>>;
  // oxlint-disable-next-line anti-slop/no-unknown-returns -- An overload implementation returns every overload's result.
  async function run(): Promise<Exit.Exit<unknown>> {
    return await Promise.resolve(Exit.succeed(value));
  }
  return run;
};
