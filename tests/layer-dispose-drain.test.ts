import { MutationObserver, QueryClient } from "@tanstack/query-core";
import { Cause, Deferred, Effect, Exit, Layer, Schema, Stream } from "effect";
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";
import {
  Rpc,
  RpcClient,
  RpcGroup,
  RpcSerialization,
  RpcServer,
} from "effect/rpc";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  createHttpApiQueryUtils,
  createRpcQueryUtils,
  getExecutionCause,
} from "#effect-api-query";

import { captureFailure } from "./fixtures/async";

const accountsRpc = RpcGroup.make(
  Rpc.make("accounts.read", {
    payload: { id: Schema.Int },
    success: Schema.Int,
  }),
  Rpc.make("accounts.rename", {
    payload: { id: Schema.Int },
    success: Schema.Int,
  }),
  Rpc.make("accounts.watch", { success: Schema.Int, stream: true })
);

interface Gate {
  readonly entered: Deferred.Deferred<boolean>;
  readonly released: Deferred.Deferred<boolean>;
}

const makeGate = (): Gate => ({
  entered: Deferred.makeUnsafe<boolean>(),
  released: Deferred.makeUnsafe<boolean>(),
});

const enter = (gate: Gate) => Deferred.succeed(gate.entered, true);

const awaitEntered = async (gate: Gate) => {
  await Effect.runPromise(Deferred.await(gate.entered));
};

const release = (gate: Gate) => {
  Deferred.doneUnsafe(gate.released, Exit.succeed(true));
};

const makeServer = (gate: Gate, events: string[]) =>
  HttpRouter.toWebHandler(
    RpcServer.layerHttp({
      group: accountsRpc,
      path: "/rpc",
      protocol: "http",
    }).pipe(
      Layer.provide(
        accountsRpc.toLayer({
          "accounts.read": () => enter(gate).pipe(Effect.andThen(Effect.never)),
          "accounts.rename": ({ id }) =>
            enter(gate).pipe(
              Effect.andThen(Deferred.await(gate.released)),
              Effect.andThen(
                Effect.sync(() => {
                  events.push("renamed");
                  return id;
                })
              )
            ),
          "accounts.watch": () =>
            Stream.concat(
              Stream.make(1),
              Stream.fromEffect(enter(gate).pipe(Effect.andThen(Effect.never)))
            ),
        })
      ),
      Layer.provide(RpcSerialization.layerNdjson),
      Layer.provide(HttpServer.layerServices)
    ),
    { disableLogger: true }
  );

const makeUtils = (server: ReturnType<typeof makeServer>, events: string[]) =>
  createRpcQueryUtils(accountsRpc, {
    layer: Layer.mergeAll(
      RpcClient.layerProtocolHttp({ url: "http://test.local/rpc" }).pipe(
        Layer.provide([
          RpcSerialization.layerNdjson,
          FetchHttpClient.layer.pipe(
            Layer.provide(
              Layer.succeed(
                FetchHttpClient.Fetch,
                async (input: RequestInfo | URL, init?: RequestInit) =>
                  await server.handler(new Request(input, init))
              )
            )
          ),
        ])
      ),
      Layer.effectDiscard(
        Effect.acquireRelease(Effect.void, () =>
          Effect.sync(() => events.push("closed"))
        )
      )
    ),
  });

const eventsApi = HttpApi.make("dispose-events").add(
  HttpApiGroup.make("accounts").add(
    HttpApiEndpoint.get("watch", "/watch", {
      success: HttpApiSchema.StreamSse({ data: Schema.Finite }),
    })
  )
);

const makeHttpUtils = (gate: Gate) =>
  createHttpApiQueryUtils(eventsApi, {
    baseUrl: "http://test.local",
    layer: FetchHttpClient.layer.pipe(
      Layer.provide(
        Layer.succeed(FetchHttpClient.Fetch, async () => {
          const body = new ReadableStream<Uint8Array>({
            start: (controller) => {
              controller.enqueue(new TextEncoder().encode("data: 1\n\n"));
              Effect.runSync(enter(gate));
            },
          });
          return await Promise.resolve(
            new Response(body, {
              headers: { "content-type": "text/event-stream" },
            })
          );
        })
      )
    ),
  });

const servers: ReturnType<typeof makeServer>[] = [];

const setup = () => {
  const gate = makeGate();
  const events: string[] = [];
  const server = makeServer(gate, events);
  servers.push(server);
  return { gate, events, rpc: makeUtils(server, events) };
};

const disposedCode = async (execution: Promise<unknown>) => {
  const cause = getExecutionCause(await captureFailure(execution));
  const reason = cause?.reasons[0];
  return reason?._tag === "Die" &&
    reason.defect instanceof Error &&
    "code" in reason.defect
    ? reason.defect.code
    : undefined;
};

describe("draining dispose", () => {
  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(async (server) => {
        await server.dispose();
      })
    );
  });

  it("finishes an in-flight mutation before closing the runtime", async () => {
    const { gate, events, rpc } = setup();
    const queryClient = new QueryClient();
    const rename = new MutationObserver(
      queryClient,
      rpc.accounts.rename.mutationOptions()
    );
    const renamed = captureFailure(rename.mutate({ id: 7 }));
    await awaitEntered(gate);
    const disposed = (async () => {
      await rpc.dispose();
      events.push("disposed");
    })();
    await expect(
      disposedCode(rpc.accounts.read.call({ input: { id: 1 } }))
    ).resolves.toBe("UtilsDisposed");
    expect(events).toStrictEqual([]);
    release(gate);
    await expect(renamed).resolves.toBe(7);
    await disposed;
    expect(events).toStrictEqual(["renamed", "closed", "disposed"]);
  });

  it("finishes an in-flight direct call before closing the runtime", async () => {
    const { gate, events, rpc } = setup();
    const called = rpc.accounts.rename.call({ input: { id: 8 } });
    await awaitEntered(gate);
    const disposed = rpc.dispose();
    release(gate);
    await expect(called).resolves.toBe(8);
    await disposed;
    expect(events).toStrictEqual(["renamed", "closed"]);
  });

  it("interrupts in-flight mutations after timeoutMs", async () => {
    const { gate, events, rpc } = setup();
    const called = captureFailure(
      rpc.accounts.rename.call({ input: { id: 9 } })
    );
    await awaitEntered(gate);
    await rpc.dispose({ timeoutMs: 5 });
    const cause = getExecutionCause(await called);
    expect(cause !== undefined && Cause.hasInterruptsOnly(cause)).toBe(true);
    expect(events).toStrictEqual(["closed"]);
  });

  it.each([-1, Number.NaN, 2_147_483_648])(
    "rejects timeoutMs %s before it disposes",
    async (timeoutMs) => {
      const { gate, events, rpc } = setup();
      await expect(rpc.dispose({ timeoutMs })).rejects.toThrow(
        "timeoutMs must be Infinity or a number of milliseconds from 0 to 2147483647"
      );
      expect(events).toStrictEqual([]);
      release(gate);
      await expect(
        rpc.accounts.rename.call({ input: { id: 11 } })
      ).resolves.toBe(11);
    }
  );

  it("waits for an in-flight mutation when timeoutMs is Infinity", async () => {
    const { gate, events, rpc } = setup();
    const called = rpc.accounts.rename.call({ input: { id: 10 } });
    await awaitEntered(gate);
    const disposed = rpc.dispose({ timeoutMs: Number.POSITIVE_INFINITY });
    await Effect.runPromise(Effect.sleep("50 millis"));
    expect(events).toStrictEqual([]);
    release(gate);
    await expect(called).resolves.toBe(10);
    await disposed;
    expect(events).toStrictEqual(["renamed", "closed"]);
  });

  it("interrupts a running query", async () => {
    const { gate, rpc } = setup();
    const queryClient = new QueryClient();
    const read = captureFailure(
      queryClient.query({
        ...rpc.accounts.read.queryOptions({ input: { id: 1 } }),
        retry: false,
      })
    );
    await awaitEntered(gate);
    await rpc.dispose();
    const cause = getExecutionCause(await read);
    expect(cause !== undefined && Cause.hasInterruptsOnly(cause)).toBe(true);
  });

  it("interrupts a running stream", async () => {
    const { gate, rpc } = setup();
    const queryClient = new QueryClient();
    const watch = captureFailure(
      queryClient.query({ ...rpc.accounts.watch.liveOptions(), retry: false })
    );
    await awaitEntered(gate);
    await rpc.dispose();
    const cause = getExecutionCause(await watch);
    expect(cause !== undefined && Cause.hasInterruptsOnly(cause)).toBe(true);
  });

  it.each(["live", "streamed"] as const)(
    "interrupts a running HTTP %s stream",
    async (view) => {
      const gate = makeGate();
      const http = makeHttpUtils(gate);
      const queryClient = new QueryClient();
      const watch = captureFailure(
        view === "live"
          ? queryClient.query({
              ...http.accounts.watch.liveOptions(),
              retry: false,
            })
          : queryClient.query({
              ...http.accounts.watch.streamedOptions({ maxChunks: 10 }),
              retry: false,
            })
      );
      await awaitEntered(gate);
      await http.dispose();
      const cause = getExecutionCause(await watch);
      expect(cause !== undefined && Cause.hasInterruptsOnly(cause)).toBe(true);
    }
  );
});
