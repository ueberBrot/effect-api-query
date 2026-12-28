import {
  configureUtils,
  createHttpApiQueryUtils,
  createRpcQueryUtils,
  type StreamLeaf,
} from "@ueberbrot/effect-api-query";
import { recoverStream } from "@ueberbrot/effect-api-query/advanced";
import { type Layer, Schema, type Stream } from "effect";
import type { Sse } from "effect/encoding";
import type { HttpClient, HttpClientError } from "effect/http";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";
import { Rpc, type RpcClient, type RpcClientError, RpcGroup } from "effect/rpc";

type Equal<Left, Right> =
  (<Value>() => Value extends Left ? 1 : 2) extends <
    Value,
  >() => Value extends Right ? 1 : 2
    ? true
    : false;
type Assert<Value extends true> = Value;

const group = RpcGroup.make(
  Rpc.make("events.watch", {
    payload: { after: Schema.Int },
    success: Schema.Struct({ cursor: Schema.Int }),
    error: Schema.Literal("offline"),
    stream: true,
  }),
  Rpc.make("events.all", { success: Schema.Int, stream: true })
);
declare const protocol: Layer.Layer<RpcClient.Protocol, "layer">;
const rpc = createRpcQueryUtils(group, { layer: protocol });
const recovered = recoverStream({
  connect: (after) => rpc.events.watch.toStream({ input: { after } }),
  cursor: ({ cursor }) => cursor,
  retryDelay: () => 1,
});
true satisfies Assert<
  Equal<
    typeof recovered,
    Stream.Stream<
      { readonly cursor: number },
      "offline" | "layer" | RpcClientError.RpcClientError
    >
  >
>;
type LeafOperation<Leaf> =
  Leaf extends StreamLeaf<infer Operation> ? Operation : never;
rpc.events.all satisfies StreamLeaf<LeafOperation<typeof rpc.events.all>>;
void rpc.events.all.toStream();
void rpc.events.all.toStream({ rpcOptions: { streamBufferSize: 4 } });
void configureUtils(rpc, { streamed: { maxChunks: 2 } }).events.watch.toStream({
  input: { after: 1 },
});
// @ts-expect-error input is required
void rpc.events.watch.toStream();
// @ts-expect-error input is checked
void rpc.events.watch.toStream({ input: { after: "1" } });

const api = HttpApi.make("api").add(
  HttpApiGroup.make("feeds").add(
    HttpApiEndpoint.get("sse", "/sse", {
      query: { after: Schema.FiniteFromString },
      success: HttpApiSchema.StreamSse({
        data: Schema.Struct({ cursor: Schema.Int }),
        error: Schema.Literal("expired"),
      }),
    }),
    HttpApiEndpoint.get("ndjson", "/ndjson", {
      success: HttpApiSchema.StreamNdjson({ schema: Schema.String }),
    })
  )
);
declare const client: Layer.Layer<HttpClient.HttpClient>;
const http = createHttpApiQueryUtils(api, { layer: client });
const sse = http.feeds.sse.toStream({
  input: { query: { after: 1 } },
  sseOptions: { maxEventSize: 10 },
});
type StreamParts<S> =
  S extends Stream.Stream<infer A, infer _E, infer R> ? [A, R] : never;
true satisfies Assert<
  Equal<StreamParts<typeof sse>, [{ readonly cursor: number }, never]>
>;
type Failure<S> =
  S extends Stream.Stream<infer _A, infer E, infer _R> ? E : never;
true satisfies Assert<
  Equal<
    Failure<typeof sse>,
    | "expired"
    | HttpClientError.HttpClientError
    | Schema.SchemaError
    | Sse.Retry
    | Sse.SseError
  >
>;
void http.feeds.ndjson.toStream();
// @ts-expect-error NDJSON has no SSE policy
void http.feeds.ndjson.toStream({ sseOptions: {} });
