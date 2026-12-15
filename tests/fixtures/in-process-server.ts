import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import type * as Rpc from "effect/rpc/Rpc";
import * as RpcClient from "effect/rpc/RpcClient";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as RpcServer from "effect/rpc/RpcServer";

export type FetchHandler = (request: Request) => Promise<Response>;

export interface InProcessServer extends AsyncDisposable {
  readonly handler: FetchHandler;
  readonly http: Layer.Layer<HttpClient.HttpClient>;
  readonly rpc: Layer.Layer<RpcClient.Protocol>;
  readonly dispose: () => Promise<void>;
}

export const fetchLayer = (handler: FetchHandler) =>
  FetchHttpClient.layer.pipe(
    Layer.provide(
      Layer.succeed(
        FetchHttpClient.Fetch,
        async (input: RequestInfo | URL, init?: RequestInit) =>
          await handler(new Request(input, init))
      )
    )
  );

const serializations = {
  json: RpcSerialization.layerJson,
  ndjson: RpcSerialization.layerNdjson,
};

export interface ServeOptions {
  readonly serialization?: keyof typeof serializations;
  readonly routes?: Layer.Layer<
    never,
    never,
    HttpRouter.HttpRouter | Layer.Success<typeof HttpServer.layerServices>
  >;
}

export function serveRpc<Rpcs extends Rpc.Any>(
  group: RpcGroup.RpcGroup<Rpcs>,
  handlers: Layer.Layer<Rpc.ToHandler<Rpcs>>,
  options?: ServeOptions
): InProcessServer;
export function serveRpc(
  group: RpcGroup.RpcGroup<Rpc.Any>,
  handlers: Layer.Layer<Rpc.ToHandler<Rpc.Any>>,
  options: ServeOptions = {}
): InProcessServer {
  const serialization = serializations[options.serialization ?? "json"];

  const server = HttpRouter.toWebHandler(
    Layer.mergeAll(
      RpcServer.layerHttp({ group, path: "/rpc", protocol: "http" }).pipe(
        Layer.provide(handlers),
        Layer.provide(serialization)
      ),
      options.routes ?? Layer.empty
    ).pipe(Layer.provide(HttpServer.layerServices)),
    { disableLogger: true }
  );

  return {
    handler: server.handler,
    http: fetchLayer(server.handler),
    rpc: RpcClient.layerProtocolHttp({ url: "http://test.local/rpc" }).pipe(
      Layer.provide([serialization, fetchLayer(server.handler)])
    ),
    dispose: server.dispose,
    [Symbol.asyncDispose]: server.dispose,
  };
}
