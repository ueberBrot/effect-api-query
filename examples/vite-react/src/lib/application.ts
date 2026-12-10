import { exampleHttpApi, exampleRpcGroup } from "@effect-api-query/contracts";
import {
  makeExampleFetchLayer,
  startExampleRpcClient,
} from "@effect-api-query/contracts/client";
import type { ExampleRpcClient } from "@effect-api-query/contracts/client";
import type { QueryClient } from "@tanstack/react-query";
import {
  createHttpApiQueryUtils,
  createRpcQueryUtils,
} from "@ueberbrot/effect-api-query";
import type { RuntimeInput } from "@ueberbrot/effect-api-query";
import { acquireQueryOwner } from "@ueberbrot/effect-api-query/advanced";
import type { QueryOwner } from "@ueberbrot/effect-api-query/advanced";
import { ManagedRuntime } from "effect";
import { HttpApiClient } from "effect/http-api";

import { makeOwnerCache, ownerKeyPrefix } from "./owner-cache.ts";
import type {
  ApplicationOwnerIdentity,
  DirectoryStorage,
} from "./owner-cache.ts";
import { makeUsersInvalidator, makeUserWrites } from "./user-writes.ts";

const makeExampleRpcQueryUtils = (
  client: ExampleRpcClient,
  runtime: RuntimeInput,
  keyPrefix: ReturnType<typeof ownerKeyPrefix>
) => createRpcQueryUtils(exampleRpcGroup, { client, keyPrefix, runtime });

export type ExampleRpcQueryUtils = ReturnType<typeof makeExampleRpcQueryUtils>;

const makeExampleHttpQueryUtils = (
  client: HttpApiClient.ForApi<typeof exampleHttpApi>,
  runtime: RuntimeInput,
  keyPrefix: ReturnType<typeof ownerKeyPrefix>
) => createHttpApiQueryUtils(exampleHttpApi, { client, keyPrefix, runtime });

export type ExampleHttpQueryUtils = ReturnType<
  typeof makeExampleHttpQueryUtils
>;

export interface ViteReactApplication {
  readonly httpQuery: ExampleHttpQueryUtils;
  readonly userWrites: ReturnType<typeof makeUserWrites>;
  readonly invalidateUsers: () => Promise<void>;
  readonly dispose: (options?: {
    readonly discardPersistence?: boolean;
  }) => Promise<void>;
  readonly identity: ApplicationOwnerIdentity;
  readonly isActive: () => boolean;
  readonly persistDirectory: () => void;
  readonly runMutation: <T>(execute: () => Promise<T>) => Promise<T>;
  readonly trackMutationOptions: ReturnType<
    typeof makeOwnerCache
  >["trackMutationOptions"];
  readonly queryClient: QueryClient;
  readonly rpcQuery: ExampleRpcQueryUtils;
}

export interface StartViteReactApplicationOptions {
  readonly rpcUrl: string;
  readonly httpBaseUrl?: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly identity?: ApplicationOwnerIdentity;
  readonly directoryStorage?: DirectoryStorage;
}

const defaultIdentity: ApplicationOwnerIdentity = {
  tenantId: "example-team",
  userId: "example-user",
  sessionGeneration: 1,
  permissionGeneration: 1,
};

export interface ViteReactApplicationClients {
  readonly rpc: {
    readonly client: ExampleRpcClient;
    readonly runtime: RuntimeInput;
  };
  readonly http: {
    readonly client: HttpApiClient.ForApi<typeof exampleHttpApi>;
    readonly runtime: RuntimeInput;
  };
}

export const prepareViteReactApplication = ({
  identity = defaultIdentity,
  directoryStorage,
}: {
  readonly identity?: ApplicationOwnerIdentity | undefined;
  readonly directoryStorage?: DirectoryStorage | undefined;
}) => {
  const keyPrefix = ownerKeyPrefix(identity);
  const capturedIdentity = Object.freeze({
    tenantId: keyPrefix[1],
    userId: keyPrefix[2],
    sessionGeneration: keyPrefix[3],
    permissionGeneration: keyPrefix[4],
  });
  return (
    lifecycle: QueryOwner<unknown>,
    clients: ViteReactApplicationClients
  ): ViteReactApplication => {
    const { queryClient } = lifecycle;
    const httpQuery = lifecycle.trackUtils(
      makeExampleHttpQueryUtils(
        clients.http.client,
        clients.http.runtime,
        keyPrefix
      )
    );
    const rpcQuery = lifecycle.trackUtils(
      makeExampleRpcQueryUtils(
        clients.rpc.client,
        clients.rpc.runtime,
        keyPrefix
      )
    );
    const owner = makeOwnerCache({
      identity: capturedIdentity,
      directoryKeys: {
        rpc: rpcQuery.users.list.queryKey(),
        http: httpQuery.users.list.queryKey(),
      },
      storage: directoryStorage,
      lifecycle,
    });
    owner.restoreDirectory();
    const invalidateUsers = makeUsersInvalidator({
      queryClient,
      rpcQuery,
      httpQuery,
      isActive: owner.isActive,
    });
    return {
      httpQuery,
      identity: owner.identity,
      isActive: owner.isActive,
      persistDirectory: owner.persistDirectory,
      runMutation: owner.runMutation,
      trackMutationOptions: owner.trackMutationOptions,
      userWrites: makeUserWrites({
        queryClient,
        rpcQuery,
        httpQuery,
        isActive: owner.isActive,
        invalidateUsers,
        trackMutationOptions: owner.trackMutationOptions,
      }),
      invalidateUsers,
      dispose: owner.retire,
      queryClient,
      rpcQuery,
    };
  };
};

export const startViteReactApplication = async ({
  rpcUrl,
  httpBaseUrl = new URL(rpcUrl, globalThis.location?.href).origin,
  identity,
  directoryStorage,
  fetch: applicationFetch,
}: StartViteReactApplicationOptions): Promise<ViteReactApplication> => {
  const assemble = prepareViteReactApplication({ identity, directoryStorage });
  const lifecycle = await acquireQueryOwner(
    async (setup) => {
      const rpcClient = await setup.acquire(
        async () => startExampleRpcClient(rpcUrl, applicationFetch),
        async (acquired) => acquired.dispose()
      );
      const httpRuntime = await setup.acquire(
        () => ManagedRuntime.make(makeExampleFetchLayer(applicationFetch)),
        async (acquired) => acquired.dispose()
      );
      const httpClient = await httpRuntime.runPromise(
        HttpApiClient.make(exampleHttpApi, {
          baseUrl: httpBaseUrl,
        })
      );
      return { rpcClient, httpRuntime, httpClient };
    },
    {
      defaultOptions: {
        mutations: { retry: false, networkMode: "always" },
        queries: { retry: false },
      },
    }
  );
  const { rpcClient, httpRuntime, httpClient } = lifecycle.resources;
  try {
    return assemble(lifecycle, {
      rpc: { client: rpcClient.client, runtime: rpcClient.runtime },
      http: { client: httpClient, runtime: httpRuntime },
    });
  } catch (error) {
    try {
      await lifecycle.dispose();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Application startup and cleanup failed",
        {
          cause: cleanupError,
        }
      );
    }
    throw error;
  }
};
