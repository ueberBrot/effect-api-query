import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

const User = Schema.Struct({ id: Schema.Int, name: Schema.String });

export const AppRpcs = RpcGroup.make(
  Rpc.make("users.read", { payload: { id: Schema.Int }, success: User })
);
