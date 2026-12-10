import { Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";

const users = HttpApiGroup.make("users").add(
  HttpApiEndpoint.get("get", "/users/:id", {
    params: { id: Schema.Int },
    success: Schema.Struct({ id: Schema.Int, name: Schema.String }),
    error: Schema.Literal("user-not-found").pipe(
      HttpApiSchema.status("NotFound")
    ),
  })
);

const orders = HttpApiGroup.make("orders").add(
  HttpApiEndpoint.get("list", "/users/:userId/orders", {
    params: { userId: Schema.Int },
    success: Schema.Array(
      Schema.Struct({ id: Schema.Int, total: Schema.Finite })
    ),
  })
);

export const AppApi = HttpApi.make("app").add(users, orders);
