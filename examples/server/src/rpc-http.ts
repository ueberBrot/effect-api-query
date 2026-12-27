import { exampleRpcGroup } from "@effect-api-query/contracts";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpStatus from "effect/http/HttpStatus";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as RpcServer from "effect/rpc/RpcServer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

const maxRpcOperations = 16;
const maxRpcResponseBytes = 1024 * 1024;

const { ndjson } = RpcSerialization;

const exceedsOperationLimit = (body: string): boolean => {
  try {
    return ndjson.makeUnsafe().decode(body).length > maxRpcOperations;
  } catch {
    return false;
  }
};

const tooLarge = (reason: string) =>
  HttpServerResponse.text(reason, {
    status: HttpStatus.fromLiteral("PayloadTooLarge"),
  });

const limitRpcRequest = Effect.fnUntraced(function* (
  handle: Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    never,
    Scope.Scope | HttpServerRequest.HttpServerRequest
  >
) {
  const request = yield* HttpServerRequest.HttpServerRequest;

  const contentType = request.headers["content-type"] ?? "";

  if (!contentType.startsWith(ndjson.contentType)) {
    return HttpServerResponse.text("Send RPC messages as NDJSON", {
      status: HttpStatus.fromLiteral("UnsupportedMediaType"),
    });
  }

  if (exceedsOperationLimit(yield* Effect.orDie(request.text))) {
    return tooLarge("Too many RPC operations");
  }

  const response = yield* handle;
  const frames = response.body;

  if (frames._tag === "Uint8Array") {
    return frames.body.byteLength > maxRpcResponseBytes
      ? tooLarge("RPC response exceeds the byte limit")
      : response;
  }

  if (frames._tag !== "Stream") {
    return response;
  }

  let remaining = maxRpcResponseBytes;

  return HttpServerResponse.stream(
    Stream.mapEffect(frames.stream, (chunk) => {
      remaining -= chunk.byteLength;

      return remaining < 0
        ? Effect.die(new Error("RPC response exceeds the byte limit"))
        : Effect.succeed(chunk);
    }),
    { contentType: ndjson.contentType }
  );
});

export const makeRpcHttpEffect = RpcServer.toHttpEffect(exampleRpcGroup, {
  streamBufferSize: 1,
}).pipe(
  Effect.provideService(RpcSerialization.RpcSerialization, ndjson),
  Effect.map(limitRpcRequest)
);
