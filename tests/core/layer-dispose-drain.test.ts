import { setImmediate } from "node:timers/promises";

import { MutationObserver, QueryClient } from "@tanstack/query-core";
import * as Cause from "effect/Cause";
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
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  configureUtils,
  createHttpApiQueryUtils,
  createRpcQueryUtils,
  getExecutionCause,
} from "#effect-api-query";

import { captureFailure, dieDefect, gate } from "../fixtures/async";
import { fetchLayer, serveRpc } from "../fixtures/in-process-server";
import type { InProcessServer } from "../fixtures/in-process-server";
import { makeSlowCleanupUtils } from "../fixtures/slow-cleanup";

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

const makeGates = () => ({ entered: gate(), released: gate() });

type Gates = ReturnType<typeof makeGates>;

const makeServer = ({ entered, released }: Gates, events: string[]) =>
  serveRpc(
    accountsRpc,
    accountsRpc.toLayer({
      "accounts.read": () =>
        Effect.sync(entered.open).pipe(Effect.andThen(Effect.never)),
      "accounts.rename": ({ id }) =>
        Effect.promise(async () => {
          entered.open();
          await released.promise;
          events.push("renamed");

          return id;
        }),
      "accounts.watch": () =>
        Stream.concat(
          Stream.make(1),
          Stream.fromEffect(
            Effect.sync(entered.open).pipe(Effect.andThen(Effect.never))
          )
        ),
    }),
    { serialization: "ndjson" }
  );

const recordClose = (events: string[]) =>
  Layer.effectDiscard(
    Effect.acquireRelease(Effect.void, () =>
      Effect.sync(() => events.push("closed"))
    )
  );

const makeUtils = (server: InProcessServer, events: string[]) =>
  createRpcQueryUtils(accountsRpc, {
    layer: Layer.merge(server.rpc, recordClose(events)),
  });

const eventsApi = HttpApi.make("dispose-events").add(
  HttpApiGroup.make("accounts").add(
    HttpApiEndpoint.get("watch", "/watch", {
      success: HttpApiSchema.StreamSse({ data: Schema.Finite }),
    })
  )
);

const makeHttpUtils = ({ entered }: Gates) =>
  createHttpApiQueryUtils(eventsApi, {
    baseUrl: "http://test.local",
    layer: fetchLayer(async () => {
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
          controller.enqueue(new TextEncoder().encode("data: 1\n\n"));
          entered.open();
        },
      });

      return await Promise.resolve(
        new Response(body, {
          headers: { "content-type": "text/event-stream" },
        })
      );
    }),
  });

const servers: InProcessServer[] = [];

const setup = () => {
  const gates = makeGates();
  const events: string[] = [];
  const server = makeServer(gates, events);
  servers.push(server);

  return { ...gates, events, rpc: makeUtils(server, events) };
};

const isInterrupted = async (execution: Promise<unknown>) => {
  const cause = getExecutionCause(await captureFailure(execution));

  return cause !== undefined && Cause.hasInterruptsOnly(cause);
};

const views = ["query", "live", "streamed"] as const;

const startSlowCleanup = async (view: (typeof views)[number]) => {
  const events: string[] = [];

  const { entered, released, http } = makeSlowCleanupUtils((event) => {
    events.push(event);
  });

  const { read, watch } = http.reports;
  const queryClient = new QueryClient();

  const interrupted = isInterrupted(
    {
      query: async () =>
        await queryClient.query(read.queryOptions({ retry: false })),
      live: async () =>
        await queryClient.query(watch.liveOptions({ retry: false })),
      streamed: async () =>
        await queryClient.query(
          watch.streamedOptions({ maxChunks: 10, retry: false })
        ),
    }[view]()
  );

  await entered.promise;

  return { events, http, interrupted, released };
};

const disposedCode = async (execution: Promise<unknown>) => {
  const defect = dieDefect(await captureFailure(execution));

  return defect instanceof Error && "code" in defect ? defect.code : undefined;
};

describe("draining dispose", () => {
  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(async (server) => {
        await server.dispose();
      })
    );
  });

  it.each([
    ["without options", undefined],
    ["with an infinite timeoutMs", { timeoutMs: Number.POSITIVE_INFINITY }],
  ])("finishes an in-flight mutation %s", async (_name, options) => {
    const { entered, released, events, rpc } = setup();
    const queryClient = new QueryClient();

    const rename = new MutationObserver(
      queryClient,
      rpc.accounts.rename.mutationOptions()
    );

    const renamed = captureFailure(rename.mutate({ id: 7 }));
    await entered.promise;

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const disposed = (async () => {
      await rpc.dispose(options);
      events.push("disposed");
    })();

    vi.runAllTimers();
    vi.useRealTimers();

    await expect(
      disposedCode(rpc.accounts.read.call({ input: { id: 1 } }))
    ).resolves.toBe("UtilsDisposed");
    expect(events).toStrictEqual([]);
    released.open();
    await expect(renamed).resolves.toBe(7);
    await disposed;
    expect(events).toStrictEqual(["renamed", "closed", "disposed"]);
  });

  it("interrupts in-flight mutations after timeoutMs", async () => {
    const { entered, events, rpc } = setup();

    const interrupted = isInterrupted(
      rpc.accounts.rename.call({ input: { id: 9 } })
    );

    await entered.promise;
    await rpc.dispose({ timeoutMs: 5 });
    await expect(interrupted).resolves.toBe(true);
    expect(events).toStrictEqual(["closed"]);
  });

  it.each([-1, Number.NaN, 2_147_483_648])(
    "rejects timeoutMs %s before it disposes",
    async (timeoutMs) => {
      const { released, events, rpc } = setup();
      await expect(rpc.dispose({ timeoutMs })).rejects.toThrow(
        "timeoutMs must be Infinity or a number of milliseconds from 0 to 2147483647"
      );
      expect(events).toStrictEqual([]);
      released.open();
      await expect(
        rpc.accounts.rename.call({ input: { id: 11 } })
      ).resolves.toBe(11);
    }
  );

  it("interrupts a running query", async () => {
    const { entered, rpc } = setup();
    const queryClient = new QueryClient();

    const interrupted = isInterrupted(
      queryClient.query({
        ...rpc.accounts.read.queryOptions({ input: { id: 1 } }),
        retry: false,
      })
    );

    await entered.promise;
    await rpc.dispose();
    await expect(interrupted).resolves.toBe(true);
  });

  it.each(views)(
    "releases the Layer after the finalizers of an interrupted %s execution",
    async (view) => {
      const { events, http, interrupted, released } =
        await startSlowCleanup(view);

      const disposed = http.dispose();
      await setImmediate();
      expect(events).toStrictEqual(["opened"]);
      released.open();
      await disposed;
      await expect(interrupted).resolves.toBe(true);
      expect(events).toStrictEqual(["opened", "cleaned", "closed"]);
    }
  );

  it.each(views)(
    "stops waiting for the finalizers of a %s execution after timeoutMs",
    async (view) => {
      const { events, http, interrupted, released } =
        await startSlowCleanup(view);

      await http.dispose({ timeoutMs: 5 });
      expect(events).toStrictEqual(["opened", "closed"]);
      released.open();
      await expect(interrupted).resolves.toBe(true);
    }
  );

  it.each(["query", "live", "call"] as const)(
    "waits for the finalizer of a %s that disposes the tree while it starts",
    async (kind) => {
      const events: string[] = [];
      let disposed: Promise<void> | undefined;

      const { entered, released, http } = makeSlowCleanupUtils(
        (event) => {
          events.push(event);
        },
        () => {
          disposed ??= http.dispose(
            kind === "call" ? { timeoutMs: 0 } : undefined
          );
        }
      );

      const { read, watch } = http.reports;
      const queryClient = new QueryClient();

      const interrupted = isInterrupted(
        {
          query: async () =>
            await queryClient.query(read.queryOptions({ retry: false })),
          live: async () =>
            await queryClient.query(watch.liveOptions({ retry: false })),
          call: async () => await read.call(),
        }[kind]()
      );

      await entered.promise;
      await setImmediate();
      expect(events).toStrictEqual(["opened"]);

      released.open();
      await disposed;
      expect(events).toStrictEqual(["opened", "cleaned", "closed"]);
      await expect(interrupted).resolves.toBe(true);
    }
  );

  it("interrupts a running stream", async () => {
    const { entered, rpc } = setup();
    const queryClient = new QueryClient();

    const interrupted = isInterrupted(
      queryClient.query({ ...rpc.accounts.watch.liveOptions(), retry: false })
    );

    await entered.promise;
    await rpc.dispose();
    await expect(interrupted).resolves.toBe(true);
  });

  it.each(["live", "streamed"] as const)(
    "interrupts a running HTTP %s stream",
    async (view) => {
      const gates = makeGates();
      const http = makeHttpUtils(gates);
      const queryClient = new QueryClient();

      const interrupted = isInterrupted(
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

      await gates.entered.promise;
      await http.dispose();
      await expect(interrupted).resolves.toBe(true);
    }
  );

  it("does not wait for a stuck query interceptor", async () => {
    const { events, released, rpc } = setup();
    const intercepted = gate();
    const resumed = gate();

    const accounts = configureUtils(rpc.accounts, {
      paths: {
        read: {
          query: {
            interceptors: [
              async ({ next }) => {
                intercepted.open();
                await resumed.promise;

                return await next();
              },
            ],
          },
        },
      },
    });

    released.open();
    await rpc.accounts.rename.call({ input: { id: 1 } });

    const read = disposedCode(
      new QueryClient().query({
        ...accounts.read.queryOptions({ input: { id: 1 } }),
        retry: false,
      })
    );

    await intercepted.promise;
    await rpc.dispose();
    expect(events).toStrictEqual(["renamed", "closed"]);
    resumed.open();
    await expect(read).resolves.toBe("UtilsDisposed");
  });
});
