import { Effect, Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";

const User = Schema.Struct({ id: Schema.Int, name: Schema.String });
const Order = Schema.Struct({ id: Schema.Int, total: Schema.Finite });

const users = HttpApiGroup.make("users").add(
  HttpApiEndpoint.get("get", "/users/:id", {
    params: { id: Schema.Int },
    query: {
      locale: Schema.String.pipe(
        Schema.withConstructorDefault(Effect.succeed("en"))
      ),
    },
    success: User,
  }),
  HttpApiEndpoint.post("create", "/users", {
    payload: Schema.Struct({ name: Schema.String }),
    success: User,
  })
);

const orders = HttpApiGroup.make("orders").add(
  HttpApiEndpoint.get("list", "/users/:userId/orders", {
    params: { userId: Schema.Int },
    success: Schema.Array(Order),
  })
);

export const AppApi = HttpApi.make("app").add(users, orders);
