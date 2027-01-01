import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Headers from "effect/http/Headers";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { createRpcQueryUtils } from "#effect-api-query";
import type { UnaryRpcOptions } from "#effect-api-query";

import { makeRpcTestClient, recordRpcClient } from "./effect-rpc";
import { makeQueryClient } from "./query-cache";

const group = RpcGroup.make(
  Rpc.make("pulse", { success: Schema.String, stream: true }),
  Rpc.make("ping", { success: Schema.String }),
  Rpc.make("read", { payload: { page: Schema.Int }, success: Schema.String }),
  Rpc.make("watch", {
    payload: { page: Schema.Int },
    success: Schema.String,
    stream: true,
  })
);

export class RequestId extends Context.Service<RequestId, string>()(
  "RequestOptionsTest/RequestId"
) {}

export const makeRequestFixture = Effect.fnUntraced(
  function* makeRequestExecutionFixture() {
    const readyClient = yield* makeRpcTestClient(group, {
      ping: () => Effect.succeed("pong"),
      pulse: () => Stream.succeed("tick"),
      read: (
        { page }: { readonly page: number },
        { headers }: { readonly headers: Headers.Headers }
      ) => Effect.succeed(`${headers["x-request-id"]}:${page}`),
      watch: (
        _payload: { readonly page: number },
        { headers }: { readonly headers: Headers.Headers }
      ) => Stream.succeed(headers["x-request-id"] ?? "missing"),
    });

    const rpcOptions = {
      context: Context.make(RequestId, "local-context"),
      headers: { "x-request-id": "pages" },
    } satisfies UnaryRpcOptions;

    const { client, requests, payloads } = recordRpcClient(readyClient);
    const streamOptions = { ...rpcOptions, streamBufferSize: 3 };

    const utils = createRpcQueryUtils(group, {
      client,
      keyPrefix: ["requests"],
    });

    return {
      queryClient: yield* makeQueryClient(),
      requests,
      payloads,
      rpcOptions,
      streamOptions,
      utils,
    };
  }
);
