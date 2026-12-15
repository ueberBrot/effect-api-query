import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { createRpcQueryUtils } from "#effect-api-query";

import { makeRpcTestClient } from "../fixtures/effect-rpc";
import { makeQueryClient } from "../fixtures/query-cache";

it.live("appends decoded values without mutating seeded sparse history", () =>
  Effect.scoped(
    Effect.gen(function* preserveSparseSeed() {
      const Watch = Rpc.make("samples.watch", {
        success: Schema.Finite,
        stream: true,
      });

      const group = RpcGroup.make(Watch);

      const client = yield* makeRpcTestClient(group, {
        "samples.watch": () => Stream.make(8),
      });

      const queryClient = yield* makeQueryClient();
      const initialData: number[] = [];
      initialData.length = 3;
      initialData[0] = 1;
      initialData[2] = 7;

      const options = createRpcQueryUtils(group, {
        client,
        keyPrefix: ["stream-publication"],
      }).samples.watch.streamedOptions({
        initialData,
        maxChunks: 4,
        refetchMode: "append",
      });

      const data = yield* Effect.promise(
        async () => await queryClient.query(options)
      );

      expect(data).toStrictEqual([1, undefined, 7, 8]);
      expect(initialData).toHaveLength(3);
      expect(initialData[0]).toBe(1);
      expect(initialData[2]).toBe(7);
      expect(1 in initialData).toBe(false);
    })
  )
);
