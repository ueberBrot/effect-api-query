import { startExampleRpcServer } from "@effect-api-query/server";
import { MutationObserver, onlineManager } from "@tanstack/react-query";
import { configureUtils } from "@ueberbrot/effect-api-query";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vite-plus/test";

import { startScoped } from "../../server/tests/fixtures/example-server.ts";
import { startViteReactApplication } from "../src/lib/application.ts";
import type { ViteReactApplication } from "../src/lib/application.ts";
import { makeMemoryStorage } from "./fixtures/memory-storage.ts";

const identity = {
  tenantId: "example-team",
  userId: "example-user",
  sessionGeneration: 1,
  permissionGeneration: 1,
};

describe("existing Vite application owner handoff", () => {
  it("captures the original identity before acquiring clients", async () => {
    await using server = await startScoped(startExampleRpcServer());
    let application: ViteReactApplication | undefined;

    try {
      const callerIdentity = { ...identity };

      const starting = startViteReactApplication({
        rpcUrl: server.rpcUrl,
        identity: callerIdentity,
      });

      callerIdentity.permissionGeneration = 7;
      application = await starting;
      expect(application.identity).toStrictEqual(identity);
      expect(Object.isFrozen(application.identity)).toBe(true);

      const expectedNamespace = `effect-api-query:v2:${JSON.stringify([
        "vite-react",
        identity.tenantId,
        identity.userId,
        identity.sessionGeneration,
        identity.permissionGeneration,
      ])}`;

      expect(application.rpcQuery.key()[0]).toBe(expectedNamespace);
      expect(application.httpQuery.key()[0]).toBe(expectedNamespace);
    } finally {
      await application?.dispose();
    }
  });

  it("attempts an accepted write while offline instead of queueing it across the handoff", async () => {
    await using server = await startScoped(startExampleRpcServer());
    let application: ViteReactApplication | undefined;
    onlineManager.setOnline(false);

    try {
      application = await startViteReactApplication({
        rpcUrl: server.rpcUrl,
        identity,
      });
      const { queryClient } = application;

      const mutation = new MutationObserver(
        queryClient,
        application.rpcQuery.users.create.mutationOptions()
      );

      const created = await mutation.mutate({ name: "Written offline" });
      expect(created.name).toBe("Written offline");
      await application.dispose();
      expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
    } finally {
      onlineManager.setOnline(true);
      await application?.dispose();
    }
  });

  it("reports concurrent persistence-removal failures after cleaning its captured owner", async () => {
    await using server = await startScoped(startExampleRpcServer());
    const persisted = makeMemoryStorage();
    const removalFailure = new Error("Storage removal failed");
    let removalFails = false;
    let application: ViteReactApplication | undefined;

    try {
      application = await startViteReactApplication({
        rpcUrl: server.rpcUrl,
        identity,
        directoryStorage: {
          ...persisted,
          removeItem: (key) => {
            if (removalFails) {
              throw removalFailure;
            }

            persisted.removeItem(key);
          },
        },
      });
      await application.queryClient.query(
        application.rpcQuery.users.list.queryOptions()
      );
      removalFails = true;

      const results = await Promise.allSettled([
        application.dispose(),
        application.dispose(),
      ]);

      expect(results).toStrictEqual([
        { status: "rejected", reason: removalFailure },
        { status: "rejected", reason: removalFailure },
      ]);
      expect(application.isActive()).toBe(false);
      expect(application.queryClient.getQueryCache().getAll()).toHaveLength(0);
    } finally {
      removalFails = false;
      await application?.dispose().catch(() => null);
    }
  });

  it("isolates delayed mutation callbacks while preserving the completed server write", async () => {
    await using server = await startScoped(startExampleRpcServer());
    const callbackEntered = Deferred.makeUnsafe<boolean>();
    const releaseCallback = Deferred.makeUnsafe<boolean>();
    const persisted = makeMemoryStorage();
    let previous: ViteReactApplication | undefined;
    let current: ViteReactApplication | undefined;

    try {
      previous = await startViteReactApplication({
        rpcUrl: server.rpcUrl,
        identity,
        directoryStorage: persisted,
      });
      const captured = previous;
      await captured.queryClient.query(
        captured.rpcQuery.users.list.queryOptions()
      );
      captured.persistDirectory();
      const streamOptions = captured.rpcQuery.diagnostics.stream.liveOptions();

      const streaming = captured.queryClient
        .query(streamOptions)
        .catch(() => null);

      await vi.waitFor(() => {
        expect({
          snapshots: persisted.values.size,
          fetching: captured.queryClient.isFetching({
            queryKey: streamOptions.queryKey,
          }),
        }).toStrictEqual({ snapshots: 1, fetching: 1 });
      });

      const mutation = new MutationObserver(captured.queryClient, {
        ...captured.rpcQuery.users.create.mutationOptions(),
        onSuccess: async (user) => {
          await Effect.runPromise(Deferred.succeed(callbackEntered, true));
          await Effect.runPromise(Deferred.await(releaseCallback));

          if (captured.isActive()) {
            captured.queryClient.setQueryData(
              captured.rpcQuery.users.get.queryKey({ input: { id: user.id } }),
              user
            );
          }

          await captured.invalidateUsers();
          captured.persistDirectory();
        },
        onSettled: async () => {
          await captured.invalidateUsers();
          captured.persistDirectory();
        },
      });

      const writing = mutation.mutate({ name: "Completed before handoff" });
      await Effect.runPromise(Deferred.await(callbackEntered));
      await captured.dispose();
      current = await startViteReactApplication({
        rpcUrl: server.rpcUrl,
        identity: { ...identity, permissionGeneration: 2 },
        directoryStorage: persisted,
      });
      expect({
        active: captured.isActive(),
        queries: captured.queryClient.getQueryCache().getAll(),
        mutations: captured.queryClient.getMutationCache().getAll(),
        snapshots: persisted.values.size,
        sameClient: current.queryClient === captured.queryClient,
      }).toStrictEqual({
        active: false,
        queries: [],
        mutations: [],
        snapshots: 0,
        sameClient: false,
      });
      expect(current.rpcQuery.key()).not.toStrictEqual(captured.rpcQuery.key());
      expect(current.httpQuery.key()).not.toStrictEqual(
        captured.httpQuery.key()
      );

      const users = await current.queryClient.query(
        current.rpcQuery.users.list.queryOptions()
      );

      const completedName = users.at(-1)?.name;
      const newKey = current.rpcQuery.users.list.queryKey();
      current.persistDirectory();
      const currentSnapshot = [...persisted.values.entries()];
      await Effect.runPromise(Deferred.succeed(releaseCallback, true));
      await writing;
      await streaming;
      expect({
        completedName,
        retiredQueries: captured.queryClient.getQueryCache().getAll(),
        invalidated: current.queryClient.getQueryState(newKey)?.isInvalidated,
        sameData: current.queryClient.getQueryData(newKey) === users,
        snapshot: [...persisted.values.entries()],
      }).toStrictEqual({
        completedName: "Completed before handoff",
        retiredQueries: [],
        invalidated: false,
        sameData: true,
        snapshot: currentSnapshot,
      });
    } finally {
      await Effect.runPromise(Deferred.succeed(releaseCallback, true));
      await previous?.dispose();
      await current?.dispose();
    }
  });

  it("drains in-flight HTTP metadata queries and blocks post-retirement metadata reads", async () => {
    await using server = await startScoped(startExampleRpcServer());
    const entered = Deferred.makeUnsafe<boolean>();
    const release = Deferred.makeUnsafe<boolean>();
    let application: ViteReactApplication | undefined;

    try {
      application = await startViteReactApplication({
        rpcUrl: server.rpcUrl,
        identity,
      });
      let downstreamCalls = 0;

      const trackedHttp = configureUtils(application.httpQuery, {
        metadata: {
          interceptors: [
            async ({ next: execute }) => {
              downstreamCalls += 1;
              const result = await execute();
              await Effect.runPromise(Deferred.succeed(entered, true));
              await Effect.runPromise(Deferred.await(release));

              return result;
            },
          ],
        },
      });

      const inFlight = application.queryClient
        .query(trackedHttp.users.list.metadataOptions())
        .catch(() => null);

      await Effect.runPromise(Deferred.await(entered));
      let disposed = false;

      const disposal = application.dispose().then(() => {
        disposed = true;

        return disposed;
      });

      await vi.waitFor(() => {
        expect(application?.isActive()).toBe(false);
      });
      await expect(
        application.queryClient.query(
          application.httpQuery.users.list.queryOptions()
        )
      ).rejects.toThrow("Query owner is retired");
      expect({
        disposed,
        cached: application.queryClient.getQueryState(
          application.httpQuery.users.list.metadataKey()
        )?.fetchStatus,
      }).toStrictEqual({ disposed: false, cached: "idle" });
      await Effect.runPromise(Deferred.succeed(release, true));
      await inFlight;
      await disposal;
      expect({
        disposed,
        queries: application.queryClient.getQueryCache().getAll(),
      }).toStrictEqual({
        disposed: true,
        queries: [],
      });
      const callsBeforePostRetirement = downstreamCalls;
      await expect(
        application.queryClient.query(trackedHttp.users.list.metadataOptions())
      ).rejects.toThrow("Query owner is retired");
      expect(downstreamCalls).toBe(callsBeforePostRetirement);
    } finally {
      await Effect.runPromise(Deferred.succeed(release, true));
      await application?.dispose();
    }
  });
});
