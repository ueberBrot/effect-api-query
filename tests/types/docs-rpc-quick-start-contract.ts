import { Effect, Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

const User = Schema.Struct({ id: Schema.Int, name: Schema.String });
const Order = Schema.Struct({ id: Schema.Int, total: Schema.Finite });

const UsersRpcs = RpcGroup.make(
  Rpc.make("users.get", {
    payload: {
      id: Schema.Int,
      locale: Schema.String.pipe(
        Schema.withConstructorDefault(Effect.succeed("en"))
      ),
    },
    success: User,
  }),
  Rpc.make("users.create", {
    payload: { name: Schema.String },
    success: User,
  })
);

const OrdersRpcs = RpcGroup.make(
  Rpc.make("orders.list", {
    payload: { userId: Schema.Int },
    success: Schema.Array(Order),
  })
);

export const AppRpcs = UsersRpcs.merge(OrdersRpcs);
