import { randomUUID } from "node:crypto";

import { User } from "@effect-api-query/contracts";
import { startExampleRpcClient } from "@effect-api-query/contracts/client";
import { startExampleRpcServer } from "@effect-api-query/server";
import { MutationObserver } from "@tanstack/react-query";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { makeExampleHost } from "../../server/src/web-handler.ts";
import { startScoped } from "../../server/tests/fixtures/example-server.ts";
import { openOperationSession } from "../../server/tests/fixtures/operation-session.ts";
import { startTanStackStartApplication } from "../src/lib/application.ts";
import type { TanStackStartApplication } from "../src/lib/application.ts";
import { startServerApplication } from "../src/lib/server-application.ts";

describe("TanStack Start application ownership", () => {
  let application: TanStackStartApplication | undefined;
  let serverScope: Scope.Closeable | undefined;

  beforeEach(async () => {
    serverScope = await Effect.runPromise(Scope.make());

    const server = await Effect.runPromise(
      startExampleRpcServer().pipe(Scope.provide(serverScope))
    );

    const session = await openOperationSession(server.url);
    application = await startTanStackStartApplication({
      rpcUrl: server.rpcUrl,
      fetch: session.fetch,
    });
  });

  afterEach(async () => {
    await application?.dispose();

    if (serverScope !== undefined) {
      await Effect.runPromise(Scope.close(serverScope, Exit.void));
    }
  });

  it("interrupts both ready clients before clearing the disposed request cache", async () => {
    const owned = application;

    if (owned === undefined) {
      throw new Error("Application was not initialized");
    }

    const rpc = owned.rpcQuery.diagnostics.slow.queryOptions({
      input: { durationMs: 60_000, operationId: "dispose-rpc" },
    });

    const http = owned.httpQuery.diagnostics.slow.queryOptions({
      input: { query: { durationMs: 60_000, operationId: "dispose-http" } },
    });

    const rpcResult = owned.queryClient.query(rpc).catch(() => "interrupted");
    const httpResult = owned.queryClient.query(http).catch(() => "interrupted");
    await expect
      .poll(
        async () =>
          await owned.queryClient.query({
            ...owned.httpQuery.diagnostics.status.queryOptions(),
            staleTime: 0,
          })
      )
      .toMatchObject({ started: 2 });
    await owned.dispose();
    await expect(rpcResult).resolves.toBe("interrupted");
    await expect(httpResult).resolves.toBe("interrupted");
    expect(owned.queryClient.getQueryCache().getAll()).toHaveLength(0);
  });

  it("keeps a ready RPC client alive until idempotent disposal", async () => {
    const ownedApplication = application;
    expect(ownedApplication).toBeDefined();

    if (ownedApplication === undefined) {
      return;
    }

    const options = ownedApplication.rpcQuery.users.list.queryOptions();

    const users = await ownedApplication.queryClient.query({
      ...options,
      staleTime: "static",
    });

    expect({
      count: users.length,
      first: users[0]?.name,
      last: users[11]?.name,
    }).toStrictEqual({
      count: 12,
      first: "Ada Lovelace",
      last: "James Gosling",
    });
    expect(
      ownedApplication.queryClient.getQueryData(options.queryKey)
    ).toStrictEqual(users);

    await Promise.all([ownedApplication.dispose(), ownedApplication.dispose()]);

    expect(
      ownedApplication.queryClient.getQueryData(options.queryKey)
    ).toBeUndefined();
  });
});

describe("TanStack Start HTTP request ownership", () => {
  it("isolates authorization, cache identity, and disposal between server requests", async () => {
    const writeToken = randomUUID();
    await using host = await startScoped(makeExampleHost(writeToken));
    const applications: TanStackStartApplication[] = [];

    try {
      const authorized = await startServerApplication({
        host,
        identity: "authorized-reader",
        request: new Request("http://example.local/http", {
          headers: { authorization: `Bearer ${writeToken}` },
        }),
      });

      applications.push(authorized);

      const anonymous = await startServerApplication({
        host,
        identity: "anonymous-reader",
        request: new Request("http://example.local/http"),
      });

      applications.push(anonymous);
      const first = authorized.httpQuery.users.list.queryOptions();
      const second = anonymous.httpQuery.users.list.queryOptions();
      expect(first.queryKey).not.toStrictEqual(second.queryKey);
      const [user] = await authorized.queryClient.query(first);

      if (user === undefined) {
        throw new Error("Expected a seeded user");
      }

      const target = {
        params: { id: user.id },
        query: { revision: user.revision },
      };

      expect({
        authorizedKey: anonymous.queryClient.getQueryData(first.queryKey),
        anonymousKey: anonymous.queryClient.getQueryData(second.queryKey),
      }).toStrictEqual({ authorizedKey: undefined, anonymousKey: undefined });
      await expect(
        anonymous.httpQuery.users.delete.mutationOptions().mutationFn(target)
      ).rejects.toMatchObject({ name: "EffectHttpApiQueryError" });
      await authorized.httpQuery.users.delete
        .mutationOptions()
        .mutationFn(target);
      const anonymousUsers = await anonymous.queryClient.query(second);
      expect({
        anonymousCount: anonymousUsers.length,
        authorizedCount: authorized.queryClient.getQueryData(first.queryKey)
          ?.length,
      }).toStrictEqual({ anonymousCount: 11, authorizedCount: 12 });
      await Promise.all([authorized.dispose(), authorized.dispose()]);
      expect({
        disposedCacheSize: authorized.queryClient.getQueryCache().getAll()
          .length,
        remainingUser: await anonymous.queryClient.query(
          anonymous.httpQuery.users.get.queryOptions({
            input: { params: { id: 2 }, query: {} },
          })
        ),
      }).toMatchObject({
        disposedCacheSize: 0,
        remainingUser: { name: "Edsger Dijkstra" },
      });
    } finally {
      await Promise.all(
        applications.map(async ({ dispose }) => {
          await dispose();
        })
      );
    }
  });
});

describe("TanStack Start execution settlement", () => {
  it("releases the ready client when a cache subscriber fails during disposal", async () => {
    const rpcUrl = "http://example.test/rpc";
    const ready = await startExampleRpcClient(rpcUrl);

    const dispose = vi.fn<() => Promise<void>>(async () => {
      await ready.dispose();
    });

    const owned = await startTanStackStartApplication({
      rpcUrl,
      rpcClient: { ...ready, dispose },
    });

    const error = new Error("cache subscriber failed");
    owned.queryClient.setQueryData(["cached"], true);

    const stop = owned.queryClient.getQueryCache().subscribe((event) => {
      if (event.type === "removed") {
        throw error;
      }
    });

    try {
      await expect(owned.dispose()).rejects.toBe(error);
      expect(dispose).toHaveBeenCalledOnce();
    } finally {
      stop();
      await ready.dispose();
    }
  });

  it.each(["unary", "stream"] as const)(
    "drains ordinary %s query finalizers before disposing ready clients",
    async (view) => {
      const entered = Deferred.makeUnsafe<boolean>();
      const closing = Deferred.makeUnsafe<boolean>();
      const release = Deferred.makeUnsafe<boolean>();
      const events: string[] = [];

      const cleanup = Deferred.succeed(closing, true).pipe(
        Effect.andThen(Deferred.await(release)),
        Effect.andThen(Effect.sync(() => events.push("finalized")))
      );

      const source =
        view === "unary"
          ? Deferred.succeed(entered, true).pipe(
              Effect.andThen(Effect.never),
              Effect.ensuring(cleanup)
            )
          : Stream.fromEffect(
              Deferred.succeed(entered, true).pipe(Effect.as("ready"))
            ).pipe(Stream.concat(Stream.never), Stream.ensuring(cleanup));

      const rpcUrl = "http://example.test/rpc";
      const ready = await startExampleRpcClient(rpcUrl);

      const application = await startTanStackStartApplication({
        rpcUrl,
        rpcClient: {
          client: {
            ...ready.client,
            // @ts-expect-error The fake client method returns a fixed source for every call option.
            "diagnostics.slow": () => source,
            // @ts-expect-error The fake client method returns a fixed source for every call option.
            "diagnostics.stream": () => source,
          },
          runtime: Effect.runPromiseExit,
          dispose: async () => {
            events.push("disposed");
            await ready.dispose();
          },
        },
      });

      const options =
        view === "unary"
          ? application.rpcQuery.diagnostics.slow.queryOptions({
              input: { durationMs: 60_000, operationId: "disposal" },
            })
          : application.rpcQuery.diagnostics.stream.streamedOptions({
              maxChunks: "unbounded",
            });

      const pending =
        view === "unary"
          ? application.queryClient.query(
              application.rpcQuery.diagnostics.slow.queryOptions({
                input: { durationMs: 60_000, operationId: "disposal" },
              })
            )
          : application.queryClient.query(
              application.rpcQuery.diagnostics.stream.streamedOptions({
                maxChunks: "unbounded",
              })
            );

      const outcome = Promise.allSettled([pending]);

      try {
        await Effect.runPromise(Deferred.await(entered));
        const disposal = application.dispose();
        await Effect.runPromise(Deferred.await(closing));
        await Effect.runPromise(Effect.sleep("20 millis"));
        expect(events).toStrictEqual([]);
        await Effect.runPromise(Deferred.succeed(release, true));
        await disposal;
        await outcome;
        expect(events).toStrictEqual(["finalized", "disposed"]);
        await expect(
          application.queryClient.query({
            queryKey: options.queryKey,
            queryFn: async () => await Promise.resolve("late"),
          })
        ).rejects.toMatchObject({ name: "AbortError" });
        expect(events).toStrictEqual(["finalized", "disposed"]);
      } finally {
        await Effect.runPromise(Deferred.succeed(release, true));
        await application.dispose();
        await outcome;
      }
    }
  );

  it.each(["rpc", "http"] as const)(
    "drains an accepted %s mutation without cancelling its work",
    async (adapter) => {
      const entered = Deferred.makeUnsafe<boolean>();
      const release = Deferred.makeUnsafe<User>();
      const events: string[] = [];

      const mutation = Deferred.succeed(entered, true).pipe(
        Effect.andThen(Deferred.await(release)),
        Effect.tap(() => Effect.sync(() => events.push("completed")))
      );

      const rpcUrl = "http://example.test/rpc";
      const ready = await startExampleRpcClient(rpcUrl);

      const application = await startTanStackStartApplication({
        rpcUrl,
        rpcClient: {
          client: {
            ...ready.client,
            // @ts-expect-error The fake client method returns a fixed effect for every call option.
            "users.create": () => mutation,
          },
          runtime: Effect.runPromiseExit,
          dispose: async () => {
            events.push("disposed");
            await ready.dispose();
          },
        },
        fetch: async () => {
          await Effect.runPromise(Deferred.succeed(entered, true));
          const user = await Effect.runPromise(Deferred.await(release));
          events.push("completed");

          return Response.json(user);
        },
      });

      const pending =
        adapter === "rpc"
          ? new MutationObserver(
              application.queryClient,
              application.rpcQuery.users.create.mutationOptions()
            ).mutate({ name: "Ada" })
          : new MutationObserver(
              application.queryClient,
              application.httpQuery.users.create.mutationOptions()
            ).mutate({ payload: { name: "Ada" } });

      const outcome = Promise.allSettled([pending]);

      try {
        await Effect.runPromise(Deferred.await(entered));
        const disposal = application.dispose();
        await Effect.runPromise(Effect.sleep("20 millis"));
        expect(events).toStrictEqual([]);

        const user = new User({
          id: 1,
          revision: "user-1",
          name: "Ada",
          locale: "en",
        });

        await Effect.runPromise(Deferred.succeed(release, user));
        await expect(pending).resolves.toStrictEqual(user);
        await disposal;
        expect(events).toStrictEqual(["completed", "disposed"]);

        const late =
          adapter === "rpc"
            ? new MutationObserver(
                application.queryClient,
                application.rpcQuery.users.create.mutationOptions()
              ).mutate({ name: "late" })
            : new MutationObserver(
                application.queryClient,
                application.httpQuery.users.create.mutationOptions()
              ).mutate({ payload: { name: "late" } });

        await expect(late).rejects.toMatchObject({ name: "AbortError" });
        expect(events).toStrictEqual(["completed", "disposed"]);
      } finally {
        await Effect.runPromise(
          Deferred.succeed(
            release,
            new User({ id: 1, revision: "user-1", name: "Ada", locale: "en" })
          )
        );
        await application.dispose();
        await outcome;
      }
    }
  );
});
