import {
  createHttpApiQueryUtils,
  createRpcQueryUtils,
  type InferQueryError,
  type OwnedUtils,
  type RpcQueryUtils,
} from "@ueberbrot/effect-api-query";
import { type Cause, type Context, Layer, Schema } from "effect";
import type { HttpClient } from "effect/http";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import {
  Rpc,
  type RpcClient,
  type RpcClientError,
  RpcGroup,
  RpcMiddleware,
} from "effect/rpc";

type Equal<Left, Right> =
  (<Value>() => Value extends Left ? 1 : 2) extends <
    Value,
  >() => Value extends Right ? 1 : 2
    ? true
    : false;
type Assert<Value extends true> = Value;

class Missing extends Schema.TaggedError<Missing>()("Missing", {
  id: Schema.Int,
}) {}

const group = RpcGroup.make(
  Rpc.make("users.get", {
    payload: { id: Schema.Int },
    success: Schema.String,
    error: Missing,
  })
);

declare const protocol: Layer.Layer<RpcClient.Protocol>;
declare const failingProtocol: Layer.Layer<RpcClient.Protocol, "offline">;
declare const httpClient: Layer.Layer<HttpClient.HttpClient>;
declare const unrelated: Layer.Layer<Context.Service<"Unrelated", string>>;

const rpc = createRpcQueryUtils(group, { layer: protocol });
true satisfies Assert<
  Equal<
    typeof rpc,
    OwnedUtils<
      RpcQueryUtils<typeof group, readonly [], RpcClientError.RpcClientError>
    >
  >
>;
true satisfies Assert<Equal<ReturnType<typeof rpc.dispose>, Promise<void>>>;

const prefixed = createRpcQueryUtils(group, {
  layer: failingProtocol,
  keyPrefix: ["tenant", 1],
});
type PrefixedFailure =
  InferQueryError<typeof prefixed.users.get> extends {
    readonly cause: Cause.Cause<infer Failure>;
  }
    ? Failure
    : never;
true satisfies Assert<
  Equal<PrefixedFailure, Missing | RpcClientError.RpcClientError | "offline">
>;

createRpcQueryUtils(group, {
  // @ts-expect-error The Layer must provide the RPC protocol.
  layer: unrelated,
});

declare const flatClient: RpcClient.RpcClient.Flat<RpcGroup.Rpcs<typeof group>>;
createRpcQueryUtils(group, {
  // @ts-expect-error The Layer form owns its client.
  layer: protocol,
  client: flatClient,
});

class Auth extends RpcMiddleware.Service<Auth>()("Auth", {
  requiredForClient: true,
}) {}
const guarded = RpcGroup.make(
  Rpc.make("secret", { success: Schema.String }).middleware(Auth)
);
declare const authClient: Layer.Layer<RpcMiddleware.ForClient<Auth>>;

createRpcQueryUtils(guarded, {
  // @ts-expect-error The Layer must provide client middleware.
  layer: protocol,
});
createRpcQueryUtils(guarded, { layer: Layer.merge(protocol, authClient) });

const api = HttpApi.make("users-api").add(
  HttpApiGroup.make("users").add(
    HttpApiEndpoint.get("get", "/users/:id", {
      params: { id: Schema.Int },
      success: Schema.String,
    })
  )
);

const http = createHttpApiQueryUtils(api, {
  baseUrl: "https://example.test",
  layer: httpClient,
});
true satisfies Assert<Equal<ReturnType<typeof http.dispose>, Promise<void>>>;
http.users.get.queryOptions({ input: { params: { id: 1 } } });

createHttpApiQueryUtils(api, {
  // @ts-expect-error The Layer must provide an HttpClient.
  layer: unrelated,
});
