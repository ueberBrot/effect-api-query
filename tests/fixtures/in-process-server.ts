import { Layer } from "effect";
import type { HttpClient } from "effect/http";
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http";
import type { Rpc, RpcGroup } from "effect/rpc";
import { RpcClient, RpcSerialization, RpcServer } from "effect/rpc";

export type FetchHandler = (request: Request) => Promise<Response>;

type ServerServices =
  | HttpRouter.HttpRouter
  | Layer.Success<typeof HttpServer.layerServices>;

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

interface ServeOptions {
  readonly serialization?: keyof typeof serializations;
  readonly routes?: Layer.Layer<never, never, ServerServices>;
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
