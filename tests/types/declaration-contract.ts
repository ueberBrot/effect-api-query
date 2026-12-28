import {
  configureUtils,
  createHttpApiQueryUtils,
  createRpcQueryUtils,
} from "@ueberbrot/effect-api-query";
import type { ConfiguredUtils } from "@ueberbrot/effect-api-query";
import type { Layer } from "effect";
import { Schema } from "effect";
import type { HttpClient } from "effect/http";
import {
  HttpApi,
  type HttpApiClient,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";
import { Rpc, RpcGroup, type RpcClient } from "effect/rpc";

const group = RpcGroup.make(
  Rpc.make("users.get", {
    payload: { id: Schema.Int },
    success: Schema.String,
  }),
  Rpc.make("users.watch", {
    payload: { id: Schema.Int },
    success: Schema.String,
    stream: true,
  })
);

const api = HttpApi.make("declaration-api").add(
  HttpApiGroup.make("users")
    .add(
      HttpApiEndpoint.get("get", "/users/:id", {
        params: { id: Schema.Int },
        success: Schema.String,
      })
    )
    .add(
      HttpApiEndpoint.post("upload", "/users", {
        payload: Schema.Struct({ name: Schema.String }).pipe(
          HttpApiSchema.asMultipart()
        ),
        success: Schema.String,
      })
    )
    .add(
      HttpApiEndpoint.get("watch", "/users", {
        success: HttpApiSchema.StreamSse({ data: Schema.String }),
      })
    )
);

declare const protocol: Layer.Layer<RpcClient.Protocol>;
declare const httpClient: Layer.Layer<HttpClient.HttpClient>;
declare const readyRpcClient: RpcClient.FromGroup<typeof group>;
declare const readyHttpClient: HttpApiClient.ForApi<typeof api>;

const rpc = createRpcQueryUtils(group, { layer: protocol });
const http = createHttpApiQueryUtils(api, { layer: httpClient });
const readyRpc = createRpcQueryUtils(group, { client: readyRpcClient });
const readyHttp = createHttpApiQueryUtils(api, { client: readyHttpClient });

const policy = { streamed: { maxChunks: 100 } } as const;

export const app: ConfiguredUtils<typeof rpc, typeof policy> = configureUtils(
  rpc,
  policy
);

export const exported = {
  getUser: rpc.users.get,
  watchUser: rpc.users.watch,
  mutateUser: rpc.users.get.mutationOptions(),
  getHttpUser: http.users.get,
  uploadHttpUser: http.users.upload,
  watchHttpUsers: http.users.watch,
  mutateHttpUser: http.users.upload.mutationOptions(),
  getUserReady: readyRpc.users.get,
  watchUserReady: readyRpc.users.watch,
  getHttpUserReady: readyHttp.users.get,
  watchHttpUsersReady: readyHttp.users.watch,
  userQuery: (id: number) => rpc.users.get.queryOptions({ input: { id } }),
  selectedUserQuery: (id: number) =>
    rpc.users.get.queryOptions({
      input: { id },
      select: (name) => name.length,
      staleTime: 1000,
    }),
  usersQuery: () =>
    rpc.users.get.infiniteOptions({
      input: (id: number) => ({ id }),
      initialPageParam: 0,
      getNextPageParam: () => undefined,
    }),
  liveUserQuery: (id: number) => rpc.users.watch.liveOptions({ input: { id } }),
  streamedUserQuery: (id: number) =>
    rpc.users.watch.streamedOptions({ input: { id }, maxChunks: 10 }),
  httpUserQuery: (id: number) =>
    http.users.get.queryOptions({ input: { params: { id } } }),
  httpUserMetadataQuery: (id: number) =>
    http.users.get.metadataOptions({ input: { params: { id } } }),
};
