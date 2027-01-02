import { QueryClient, QueryObserver } from "@tanstack/query-core";
import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vite-plus/test";

import { createRpcQueryUtils } from "#effect-api-query";

import { serveRpc } from "../fixtures/in-process-server";
import { waitForQueryState } from "../fixtures/query-cache";

const chat = RpcGroup.make(
  Rpc.make("chat.watch", {
    payload: { room: Schema.String, after: Schema.Int },
    success: Schema.Struct({ id: Schema.Int }),
    error: Schema.Literal("dropped"),
    stream: true,
  })
);

describe("resumed stream history", () => {
  it("resumes one cached history from its last element after drops and a remount", async () => {
    const cursors: number[] = [];

    await using server = serveRpc(
      chat,
      chat.toLayer({
        "chat.watch": ({ after }) => {
          cursors.push(after);

          return Stream.make({ id: after + 1 }, { id: after + 2 }).pipe(
            Stream.concat(
              cursors.length < 4
                ? Stream.fail("dropped" as const)
                : Stream.never
            )
          );
        },
      }),
      { serialization: "ndjson" }
    );

    const rpc = createRpcQueryUtils(chat, { layer: server.rpc });
    const queryClient = new QueryClient();

    const from = (after: number) =>
      rpc.chat.watch.streamedOptions({
        input: { room: "a", after },
        maxChunks: 6,
        refetchMode: "append",
        retry: true,
        retryDelay: 0,
      });

    const start = from(0);

    const options = {
      ...start,
      queryFn: async (context: Parameters<typeof start.queryFn>[0]) => {
        const last = context.client.getQueryData(start.queryKey)?.at(-1);

        return await from(last?.id ?? 0).queryFn(context);
      },
    };

    const ids = () =>
      queryClient.getQueryData(start.queryKey)?.map(({ id }) => id);

    const observeUntil = async (last: number) => {
      const observer = new QueryObserver(queryClient, options);
      const stop = observer.subscribe(() => {});
      const initial = observer.getCurrentResult().data;

      try {
        await Effect.runPromise(
          waitForQueryState(queryClient, () => ids()?.at(-1) === last)
        );

        return { initial, history: ids() };
      } finally {
        stop();
      }
    };

    try {
      const first = await observeUntil(8);
      expect(first.history).toStrictEqual([3, 4, 5, 6, 7, 8]);
      const remounted = await observeUntil(10);
      expect(remounted.initial?.map(({ id }) => id)).toStrictEqual(
        first.history
      );
      expect(remounted.history).toStrictEqual([5, 6, 7, 8, 9, 10]);

      expect(cursors).toStrictEqual([0, 2, 4, 6, 8]);
      expect(queryClient.getQueryCache().getAll()).toHaveLength(1);
    } finally {
      queryClient.clear();
      await rpc.dispose();
    }
  });
});
