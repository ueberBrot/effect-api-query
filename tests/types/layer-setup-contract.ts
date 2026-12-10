import {
  configureUtils,
  createHttpApiQueryUtils,
  createRpcQueryUtils,
  type DisposeOptions,
  type InferQueryError,
  type LayerOwnedUtils,
  type RpcQueryUtils,
} from "@ueberbrot/effect-api-query";
import { acquireQueryOwner } from "@ueberbrot/effect-api-query/advanced";
import {
  type Cause,
  Context,
  Effect,
  Layer,
  type ManagedRuntime,
  Schema,
} from "effect";
import type { HttpClient } from "effect/http";
import {
  HttpApi,
  type HttpApiClient,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
} from "effect/http-api";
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
    LayerOwnedUtils<
      RpcQueryUtils<
        typeof group,
        readonly [],
        RpcClientError.RpcClientError,
        "layer"
      >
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

class Decoding extends Context.Service<
  Decoding,
  { readonly ready: Effect.Effect<void> }
>()("Decoding") {}
const decoded = RpcGroup.make(
  Rpc.make("profile", {
    success: Schema.String.pipe(
      Schema.middlewareDecoding((decoding) =>
        Effect.flatMap(Decoding, ({ ready }) => Effect.andThen(ready, decoding))
      )
    ),
  })
);
declare const decodingLayer: Layer.Layer<Decoding>;
const decodedRpc = createRpcQueryUtils(decoded, {
  layer: Layer.merge(protocol, decodingLayer),
});
true satisfies Assert<
  Equal<Effect.Services<ReturnType<typeof decodedRpc.profile.effect>>, never>
>;
declare const decodedClient: RpcClient.RpcClient.Flat<
  RpcGroup.Rpcs<typeof decoded>
>;
declare const decodingRuntime: ManagedRuntime.ManagedRuntime<Decoding, never>;
const decodedReady = createRpcQueryUtils(decoded, {
  client: decodedClient,
  runtime: decodingRuntime,
});
true satisfies Assert<
  Equal<
    Effect.Services<ReturnType<typeof decodedReady.profile.effect>>,
    Decoding
  >
>;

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

createRpcQueryUtils(group, {
  // @ts-expect-error The Layer form owns its runtime.
  layer: protocol,
  runtime: async (effect) => {
    throw new Error(String(effect));
  },
});

class HttpAuth extends HttpApiMiddleware.Service<HttpAuth>()("HttpAuth", {
  requiredForClient: true,
}) {}
const guardedApi = HttpApi.make("guarded-api").add(
  HttpApiGroup.make("account").add(
    HttpApiEndpoint.get("me", "/me", { success: Schema.String }).middleware(
      HttpAuth
    )
  )
);
declare const httpAuthClient: Layer.Layer<
  HttpApiMiddleware.ForClient<HttpAuth>
>;

createHttpApiQueryUtils(guardedApi, {
  // @ts-expect-error The Layer must provide client middleware.
  layer: httpClient,
});
createHttpApiQueryUtils(guardedApi, {
  layer: Layer.merge(httpClient, httpAuthClient),
});

declare const httpApiClient: HttpApiClient.ForApi<typeof api>;
createHttpApiQueryUtils(api, {
  // @ts-expect-error The Layer form owns its client.
  layer: httpClient,
  client: httpApiClient,
});

declare const failingHttpClient: Layer.Layer<HttpClient.HttpClient, "offline">;
const failingHttp = createHttpApiQueryUtils(api, { layer: failingHttpClient });
type HttpLayerFailure =
  InferQueryError<typeof failingHttp.users.get> extends {
    readonly cause: Cause.Cause<infer Failure>;
  }
    ? Failure
    : never;
true satisfies Assert<"offline" extends HttpLayerFailure ? true : false>;

const configured = configureUtils(rpc, { query: { staleTime: 1 } });
true satisfies Assert<
  Equal<typeof configured.dispose, (options?: DisposeOptions) => Promise<void>>
>;
void rpc.dispose({ timeoutMs: 5000 });
// @ts-expect-error The timeout is a number of milliseconds.
void rpc.dispose({ timeoutMs: "5 seconds" });
// @ts-expect-error The option is timeoutMs.
void rpc.dispose({ timeout: 5000 });
true satisfies Assert<
  Equal<(typeof configured)[typeof Symbol.asyncDispose], () => Promise<void>>
>;
const scopedRead = async () => {
  await using scopedRpc = createRpcQueryUtils(group, { layer: protocol });
  await using scopedHttp = createHttpApiQueryUtils(api, { layer: httpClient });
  await using scopedConfigured = configureUtils(scopedRpc, {
    query: { staleTime: 1 },
  });
  void scopedHttp.users.get;
  return await scopedConfigured.users.get.call({ input: { id: 1 } });
};
true satisfies Assert<Equal<Awaited<ReturnType<typeof scopedRead>>, string>>;
void acquireQueryOwner(async (setup) => {
  const tracked = setup.trackUtils(rpc);
  true satisfies Assert<
    Equal<typeof tracked.dispose, (options?: DisposeOptions) => Promise<void>>
  >;
  return tracked;
});
