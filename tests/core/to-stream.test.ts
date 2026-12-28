import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Layer from "effect/Layer";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vite-plus/test";

import {
  createHttpApiQueryUtils,
  createRpcQueryUtils,
} from "#effect-api-query";
import { prepareInput, recoverStream } from "#effect-api-query/advanced";

import { captureFailure, gate } from "../fixtures/async";
import { fetchLayer, serveRpc } from "../fixtures/in-process-server";

const Event = Schema.Struct({ cursor: Schema.Int });

const group = RpcGroup.make(
  Rpc.make("events.watch", {
    payload: { after: Schema.Int },
    success: Event,
    error: Schema.Literal("offline"),
    stream: true,
  })
);

const server = (hang = Effect.never, seen: number[] = []) =>
  serveRpc(
    group,
    group.toLayer({
      "events.watch": ({ after }) => {
        seen.push(after);

        if (after === 0) {
          return Stream.make({ cursor: 1 }, { cursor: 2 }).pipe(
            Stream.concat(Stream.fail("offline" as const))
          );
        }

        return after === 2
          ? Stream.make({ cursor: 3 })
          : Stream.make({ cursor: after + 1 }).pipe(
              Stream.concat(Stream.fromEffect(hang))
            );
      },
    }),
    { serialization: "ndjson" }
  );

describe("toStream on a Layer-owned tree", () => {
  it("recovers over one client", async () => {
    const seen: number[] = [];
    await using host = server(undefined, seen);
    let acquired = 0;

    await using rpc = createRpcQueryUtils(group, {
      layer: Layer.merge(
        host.rpc,
        Layer.effectDiscard(
          Effect.sync(() => {
            acquired += 1;
          })
        )
      ),
    });

    const events = recoverStream({
      connect: (after) => rpc.events.watch.toStream({ input: { after } }),
      cursor: ({ cursor }) => cursor,
      retryDelay: () => 0,
    });

    await expect(
      Effect.runPromise(Stream.runCollect(events))
    ).resolves.toStrictEqual([{ cursor: 1 }, { cursor: 2 }, { cursor: 3 }]);
    expect({ seen, acquired }).toStrictEqual({ seen: [0, 2], acquired: 1 });
  });

  it("sends a prepared input and headers", async () => {
    const requests: unknown[] = [];

    await using host = serveRpc(
      group,
      group.toLayer({
        "events.watch": ({ after }, { headers }) => {
          requests.push({ after, tenant: headers["x-tenant"] });

          return Stream.make({ cursor: after + 1 });
        },
      }),
      { serialization: "ndjson" }
    );

    await using rpc = createRpcQueryUtils(group, { layer: host.rpc });
    const { watch } = rpc.events;

    await expect(
      Effect.runPromise(
        Stream.runCollect(
          watch.toStream({
            input: prepareInput(watch, { after: 6 }),
            rpcOptions: { headers: { "x-tenant": "acme" } },
          })
        )
      )
    ).resolves.toStrictEqual([{ cursor: 7 }]);
    expect(requests).toStrictEqual([{ after: 6, tenant: "acme" }]);
  });

  it("ends an RPC stream when dispose closes its client", async () => {
    const entered = gate();

    await using host = server(
      Effect.sync(entered.open).pipe(Effect.andThen(Effect.never))
    );

    const rpc = createRpcQueryUtils(group, { layer: host.rpc });
    const states: string[] = [];

    const running = Effect.runPromiseExit(
      recoverStream({
        connect: (after) => rpc.events.watch.toStream({ input: { after } }),
        initialCursor: 5,
        cursor: ({ cursor }) => cursor,
        retryDelay: () => 0,
        onState: ({ status }) => Effect.sync(() => states.push(status)),
      }).pipe(Stream.runDrain)
    );

    await entered.promise;
    await rpc.dispose();
    const exit = await running;
    expect(exit._tag).toBe("Failure");
    expect(states.at(-1)).toBe("stopped");
  });

  it("stops recovery instead of retrying on a disposed tree", async () => {
    await using host = server();
    const rpc = createRpcQueryUtils(group, { layer: host.rpc });
    const states: string[] = [];

    const running = captureFailure(
      Effect.runPromise(
        recoverStream({
          connect: (after) => rpc.events.watch.toStream({ input: { after } }),
          cursor: ({ cursor }) => cursor,
          retryDelay: (_cause, attempt) => (attempt < 5 ? 0 : undefined),
          onState: ({ status }) =>
            Effect.promise(async () => {
              states.push(status);

              if (status === "backing-off") {
                await rpc.dispose();
              }
            }),
        }).pipe(Stream.runDrain)
      )
    );

    await expect(running).resolves.toMatchObject({ code: "UtilsDisposed" });
    expect(states).toStrictEqual([
      "connecting",
      "connected",
      "connected",
      "backing-off",
      "connecting",
      "failed",
    ]);
  });

  it("unwraps SSE and applies sseOptions", async () => {
    const api = HttpApi.make("api").add(
      HttpApiGroup.make("events").add(
        HttpApiEndpoint.get("watch", "/watch", {
          success: HttpApiSchema.StreamSse({ data: Schema.Finite }),
        })
      )
    );

    await using http = createHttpApiQueryUtils(api, {
      baseUrl: "http://test.local",
      layer: fetchLayer(
        async () =>
          await Promise.resolve(
            new Response(
              new ReadableStream<Uint8Array>({
                start: (controller) => {
                  for (const chunk of [
                    "data: 1\n\n",
                    "data: 22222222",
                    "\n\n",
                  ]) {
                    controller.enqueue(new TextEncoder().encode(chunk));
                  }

                  controller.close();
                },
              }),
              { headers: { "content-type": "text/event-stream" } }
            )
          )
      ),
    });

    await expect(
      Effect.runPromise(Stream.runCollect(http.events.watch.toStream()))
    ).resolves.toStrictEqual([1, 22_222_222]);
    await expect(
      Effect.runPromise(
        Stream.runCollect(
          http.events.watch.toStream({ sseOptions: { maxEventSize: 8 } })
        )
      )
    ).rejects.toThrow(/size/iu);
    expect(() =>
      http.events.watch.toStream({ sseOptions: { maxEventSize: 0 } })
    ).toThrow(/maxEventSize/u);
  });
});
