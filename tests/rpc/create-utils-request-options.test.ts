import { expect, it } from "@effect/vitest";
import { MutationObserver, skipToken } from "@tanstack/query-core";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import { makeRequestFixture, RequestId } from "../fixtures/rpc-requests";

it.effect(
  "reuses request options across query refetches and direct RPC calls",
  () =>
    Effect.gen(function* forwardQueryRequestOptions() {
      const { queryClient, requests, rpcOptions, utils } =
        yield* makeRequestFixture();

      const options = utils.read.queryOptions({
        input: { page: 0 },
        rpcOptions,
        staleTime: 0,
      });

      const query = Effect.promise(
        async () => await queryClient.query(options)
      );

      expect([yield* query, yield* query]).toStrictEqual([
        "pages:0",
        "pages:0",
      ]);

      const direct = { input: { page: 7 }, rpcOptions };

      const call = yield* Effect.promise(
        async () => await utils.read.call(direct)
      );

      expect([call, yield* utils.read.effect(direct)]).toStrictEqual([
        "pages:7",
        "pages:7",
      ]);

      expect(requests).toStrictEqual([
        rpcOptions,
        rpcOptions,
        rpcOptions,
        rpcOptions,
      ]);
      expect(options).not.toHaveProperty("rpcOptions");
      expect(rpcOptions.headers).toStrictEqual({ "x-request-id": "pages" });
    })
);

it.effect("forwards static request options to every infinite page", () =>
  Effect.gen(function* forwardInfinitePageRequestOptions() {
    const { queryClient, requests, rpcOptions, utils } =
      yield* makeRequestFixture();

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
      yield* makeRequestFixture();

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

it.effect("forwards static request options to both stream views", () =>
  Effect.gen(function* forwardStreamRequestOptions() {
    const { queryClient, requests, streamOptions, utils } =
      yield* makeRequestFixture();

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
  })
);

it.effect("consumes request options when skipping every query view", () =>
  Effect.gen(function* consumeSkippedRequestOptions() {
    const { queryClient, requests, rpcOptions, streamOptions, utils } =
      yield* makeRequestFixture();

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
    expect(requests).toStrictEqual([undefined]);
  })
);
