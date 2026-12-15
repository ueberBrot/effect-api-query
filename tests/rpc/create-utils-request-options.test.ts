import { expect, it } from "@effect/vitest";
import { MutationObserver, QueryClient, skipToken } from "@tanstack/query-core";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Headers from "effect/http/Headers";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { createRpcQueryUtils } from "#effect-api-query";
import type { UnaryRpcOptions, StreamingRpcOptions } from "#effect-api-query";

import { makeRpcTestClient } from "../fixtures/effect-rpc";

const group = RpcGroup.make(
  Rpc.make("read", { payload: { page: Schema.Int }, success: Schema.String }),
  Rpc.make("watch", {
    payload: { page: Schema.Int },
    success: Schema.String,
    stream: true,
  })
);

it.effect(
  "forwards request options on query executions and consumes them before returning options",
  () =>
    Effect.gen(function* forwardQueryRequestOptions() {
      const readyClient = yield* makeRpcTestClient(group, {
        read: (
          _payload: { readonly page: number },
          { headers }: { readonly headers: Headers.Headers }
        ) => Effect.succeed(headers["x-request-id"] ?? "missing"),
        watch: (
          _payload: { readonly page: number },
          { headers }: { readonly headers: Headers.Headers }
        ) => Stream.succeed(headers["x-request-id"] ?? "missing"),
      });

      const requests: unknown[] = [];

      const client: typeof readyClient = (tag, payload, options) => {
        requests.push(options);

        return readyClient(tag, payload, options);
      };

      const utils = createRpcQueryUtils(group, {
        client,
        keyPrefix: ["requests"],
      });

      const rpcOptions = {
        headers: { "x-request-id": "query" },
        context: Context.empty(),
      } satisfies UnaryRpcOptions;

      const options = utils.read.queryOptions({
        input: { page: 0 },
        rpcOptions,
        staleTime: 0,
      });

      const queryClient = new QueryClient();
      expect(
        yield* Effect.promise(async () => await queryClient.query(options))
      ).toBe("query");
      expect(
        yield* Effect.promise(async () => await queryClient.query(options))
      ).toBe("query");
      expect(requests).toStrictEqual([rpcOptions, rpcOptions]);
      expect(options).not.toHaveProperty("rpcOptions");
      expect(rpcOptions.headers).toStrictEqual({ "x-request-id": "query" });
    })
);

class RequestId extends Context.Service<RequestId, string>()(
  "RequestOptionsTest/RequestId"
) {}

const makeExecutionFixture = Effect.fnUntraced(
  function* makeRequestExecutionFixture() {
    const readyClient = yield* makeRpcTestClient(group, {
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
    };

    const requests: unknown[] = [];

    const client: typeof readyClient = (tag, payload, options) => {
      requests.push(options);

      return readyClient(tag, payload, options);
    };

    const utils = createRpcQueryUtils(group, {
      client,
      keyPrefix: ["requests"],
    });

    return { queryClient: new QueryClient(), requests, rpcOptions, utils };
  }
);

it.effect("forwards static request options to every infinite page", () =>
  Effect.gen(function* forwardInfinitePageRequestOptions() {
    const { queryClient, requests, rpcOptions, utils } =
      yield* makeExecutionFixture();

    const infinite = utils.read.infiniteOptions({
      input: (page: number) => ({ page }),
      initialPageParam: 0,
      getNextPageParam: (_last, _all, page) => page + 1,
      rpcOptions,
    });

    expect(
      yield* Effect.promise(
        async () => await queryClient.infiniteQuery({ ...infinite, pages: 2 })
      )
    ).toStrictEqual({ pageParams: [0, 1], pages: ["pages:0", "pages:1"] });
    expect(requests).toStrictEqual([rpcOptions, rpcOptions]);
    expect(infinite).not.toHaveProperty("rpcOptions");
    expect(Context.get(rpcOptions.context, RequestId)).toBe("local-context");
  })
);

it.effect("forwards static request options to every mutation", () =>
  Effect.gen(function* forwardMutationRequestOptions() {
    const { queryClient, requests, rpcOptions, utils } =
      yield* makeExecutionFixture();

    const mutation = utils.read.mutationOptions({ rpcOptions });
    const observer = new MutationObserver(queryClient, mutation);
    expect(
      yield* Effect.promise(async () => await observer.mutate({ page: 3 }))
    ).toBe("pages:3");
    expect(
      yield* Effect.promise(async () => await observer.mutate({ page: 4 }))
    ).toBe("pages:4");
    expect(requests).toStrictEqual([rpcOptions, rpcOptions]);
    expect(mutation).not.toHaveProperty("rpcOptions");
    expect(Context.get(rpcOptions.context, RequestId)).toBe("local-context");
  })
);

it.effect("forwards request options on direct RPC execution", () =>
  Effect.gen(function* forwardDirectRequestOptions() {
    const { rpcOptions, utils } = yield* makeExecutionFixture();
    const options = { input: { page: 7 }, rpcOptions };
    expect(
      yield* Effect.promise(async () => await utils.read.call(options))
    ).toBe("pages:7");
    expect(yield* utils.read.effect(options)).toBe("pages:7");
  })
);

it.effect("forwards static request options to both stream views", () =>
  Effect.gen(function* forwardStreamRequestOptions() {
    const { queryClient, requests, rpcOptions, utils } =
      yield* makeExecutionFixture();

    const streamOptions = {
      ...rpcOptions,
      streamBufferSize: 3,
    } satisfies StreamingRpcOptions;

    const streamed = utils.watch.streamedOptions({
      maxChunks: "unbounded",
      input: { page: 0 },
      rpcOptions: streamOptions,
    });

    const live = utils.watch.liveOptions({
      input: { page: 0 },
      rpcOptions: streamOptions,
    });

    expect(
      yield* Effect.promise(async () => await queryClient.query(streamed))
    ).toStrictEqual(["pages"]);
    expect(
      yield* Effect.promise(async () => await queryClient.query(live))
    ).toBe("pages");
    expect(requests).toStrictEqual([streamOptions, streamOptions]);

    for (const options of [streamed, live]) {
      expect(options).not.toHaveProperty("rpcOptions");
    }

    expect(Context.get(rpcOptions.context, RequestId)).toBe("local-context");
  })
);

it.effect("consumes request options when skipping every query view", () =>
  Effect.gen(function* consumeSkippedRequestOptions() {
    const { queryClient, requests, rpcOptions, utils } =
      yield* makeExecutionFixture();

    const streamOptions = { ...rpcOptions, streamBufferSize: 3 };

    const skipped = [
      utils.read.queryOptions({ input: skipToken, rpcOptions }),
      utils.read.infiniteOptions({
        input: skipToken,
        rpcOptions,
        initialPageParam: 0,
        getNextPageParam: () => 1,
      }),
      utils.watch.streamedOptions({
        maxChunks: "unbounded",
        input: skipToken,
        rpcOptions: streamOptions,
      }),
      utils.watch.liveOptions({ input: skipToken, rpcOptions: streamOptions }),
    ];

    for (const options of skipped) {
      expect(options.queryFn).toBe(skipToken);
      expect(options).not.toHaveProperty("rpcOptions");
    }

    yield* Effect.promise(
      async () =>
        await queryClient.query(utils.read.queryOptions({ input: { page: 9 } }))
    );
    expect(requests.at(-1)).toBeUndefined();
  })
);
