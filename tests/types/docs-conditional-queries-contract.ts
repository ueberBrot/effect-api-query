import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { Rpc, RpcGroup } from "effect/rpc";

const UserSchema = Schema.Struct({ id: Schema.Int, name: Schema.String });

export const AppRpcs = RpcGroup.make(
  Rpc.make("users.get", { payload: { id: Schema.Int }, success: UserSchema }),
  Rpc.make("events.watch", {
    payload: { channel: Schema.String },
    success: Schema.String,
    stream: true,
  })
);

export const AppApi = HttpApi.make("conditional-users").add(
  HttpApiGroup.make("users").add(
    HttpApiEndpoint.get("get", "/users/:id", {
      params: { id: Schema.Int },
      success: UserSchema,
    })
  )
);
