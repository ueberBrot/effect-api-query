import {
  configureUtils,
  createHttpApiQueryUtils,
  createRpcQueryUtils,
  type DisposeOptions,
  type HttpApiQueryUtils,
  type InferInput,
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

import { app, exported } from "./declaration-contract.ts";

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
const DecodedProfile = Schema.String.pipe(
  Schema.middlewareDecoding((decoding) =>
    Effect.flatMap(Decoding, ({ ready }) => Effect.andThen(ready, decoding))
  )
);
const decoded = RpcGroup.make(Rpc.make("profile", { success: DecodedProfile }));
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

true satisfies Assert<
  Equal<InferInput<typeof exported.getUser>, InferInput<typeof rpc.users.get>>
>;

createHttpApiQueryUtils(api, {
  // @ts-expect-error The Layer must provide an HttpClient.
  layer: unrelated,
});

createRpcQueryUtils(group, {
  // @ts-expect-error The Layer form owns its runtime.
  layer: protocol,
  runtime: Effect.runPromiseExit,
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
const decodedApi = HttpApi.make("decoded-api")
  .add(
    HttpApiGroup.make("users").add(
      HttpApiEndpoint.get("profile", "/profile", { success: DecodedProfile })
    )
  )
  .add(
    HttpApiGroup.make("root", { topLevel: true }).add(
      HttpApiEndpoint.get("me", "/me", { success: DecodedProfile })
    )
  );
const decodedHttp = createHttpApiQueryUtils(decodedApi, {
  layer: Layer.merge(httpClient, decodingLayer),
});
true satisfies Assert<
  Equal<
    Effect.Services<
      | ReturnType<typeof decodedHttp.users.profile.effect>
      | ReturnType<typeof decodedHttp.me.effect>
    >,
    never
  >
>;
declare const decodedHttpClient: HttpApiClient.ForApi<typeof decodedApi>;
const prefixedHttp = createHttpApiQueryUtils(decodedApi, {
  layer: Layer.merge(httpClient, decodingLayer),
  keyPrefix: ["app"],
});
true satisfies Assert<
  Equal<
    Effect.Services<ReturnType<typeof prefixedHttp.users.profile.effect>>,
    never
  >
>;

const decodedHttpReady = createHttpApiQueryUtils(decodedApi, {
  client: decodedHttpClient,
  runtime: decodingRuntime,
});
true satisfies Assert<
  Equal<
    Effect.Services<ReturnType<typeof decodedHttpReady.users.profile.effect>>,
    Decoding
  >
>;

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

const nestedAny = RpcGroup.make(
  Rpc.make("search", {
    payload: {
      filter: Schema.Any,
      facets: Schema.Record(Schema.String, Schema.Any),
    },
  })
);
createRpcQueryUtils(nestedAny, { layer: protocol });

const nestedAnyApi = HttpApi.make("nested-any").add(
  HttpApiGroup.make("search").add(
    HttpApiEndpoint.post("run", "/search", {
      payload: Schema.Struct({ filter: Schema.Any }),
    })
  )
);
createHttpApiQueryUtils(nestedAnyApi, { layer: httpClient });

const secretMap = RpcGroup.make(
  Rpc.make("login", {
    payload: {
      secrets: Schema.ReadonlyMap(
        Schema.String,
        Schema.RedactedFromValue(Schema.String)
      ),
    },
  })
);
// @ts-expect-error A Redacted value in a Map requires a key encoder.
createRpcQueryUtils(secretMap, { layer: protocol });

const secretMapKey = RpcGroup.make(
  Rpc.make("login", {
    payload: {
      secrets: Schema.ReadonlyMap(
        Schema.RedactedFromValue(Schema.String),
        Schema.String
      ),
    },
  })
);
// @ts-expect-error A Redacted key in a Map requires a key encoder.
createRpcQueryUtils(secretMapKey, { layer: protocol });

const secretSet = RpcGroup.make(
  Rpc.make("login", {
    payload: {
      secrets: Schema.ReadonlySet(Schema.RedactedFromValue(Schema.String)),
    },
  })
);
// @ts-expect-error A Redacted value in a Set requires a key encoder.
createRpcQueryUtils(secretSet, { layer: protocol });
rpc satisfies RpcQueryUtils<
  typeof group,
  readonly [],
  RpcClientError.RpcClientError
>;
decodedHttp satisfies HttpApiQueryUtils<typeof decodedApi>;

void app.users.watch.streamedOptions({ input: { id: 1 } });
