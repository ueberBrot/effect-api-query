import { exampleHttpApi, exampleRpcGroup } from "@effect-api-query/contracts";
import {
  startExampleHttpClient,
  startExampleRpcClient,
} from "@effect-api-query/contracts/client";
import type {
  ExampleRpcClient,
  StartedExampleRpcClient,
} from "@effect-api-query/contracts/client";
import type { QueryClient } from "@tanstack/react-query";
import {
  createHttpApiQueryUtils,
  createRpcQueryUtils,
} from "@ueberbrot/effect-api-query";
import type { RuntimeInput } from "@ueberbrot/effect-api-query";
import { acquireQueryOwner } from "@ueberbrot/effect-api-query/advanced";
import * as HttpApiClient from "effect/http-api/HttpApiClient";

export type StartKeyPrefix = readonly ["tanstack-start", string];

const makeExampleRpcQueryUtils = (
  client: ExampleRpcClient,
  runtime: RuntimeInput,
  keyPrefix: StartKeyPrefix
) =>
  createRpcQueryUtils(exampleRpcGroup, {
    client,
    keyPrefix,
    runtime,
  });

export type ExampleRpcQueryUtils = ReturnType<typeof makeExampleRpcQueryUtils>;

const makeExampleHttpQueryUtils = (
  client: HttpApiClient.ForApi<typeof exampleHttpApi>,
  runtime: RuntimeInput,
  keyPrefix: StartKeyPrefix
) =>
  createHttpApiQueryUtils(exampleHttpApi, {
    client,
    keyPrefix,
    runtime,
  });

export interface TanStackStartApplication {
  readonly keyPrefix: StartKeyPrefix;
  readonly httpQuery: ReturnType<typeof makeExampleHttpQueryUtils>;
  readonly invalidateUsers: () => Promise<void>;
  readonly dispose: () => Promise<void>;
  readonly queryClient: QueryClient;
  readonly rpcQuery: ExampleRpcQueryUtils;
}

export interface StartTanStackStartApplicationOptions {
  readonly rpcUrl: string;
  readonly rpcClient?: StartedExampleRpcClient;
  readonly fetch?: typeof globalThis.fetch;
  readonly identity?: string;
}

export const startTanStackStartApplication = async ({
  rpcUrl,
  rpcClient: readyRpcClient,
  fetch: applicationFetch,
  identity = "example",
}: StartTanStackStartApplicationOptions): Promise<TanStackStartApplication> => {
  const keyPrefix: StartKeyPrefix = ["tanstack-start", identity];

  const { queryClient, dispose, resources } = await acquireQueryOwner(
    async (setup) => {
      const rpc = await setup.acquire(
        async () =>
          readyRpcClient ?? startExampleRpcClient(rpcUrl, applicationFetch),
        async (acquired) => acquired.dispose()
      );

      const http = await setup.acquire(
        async () =>
          startExampleHttpClient(
            HttpApiClient.make(exampleHttpApi, {
              baseUrl: new URL(rpcUrl, globalThis.location?.href).origin,
            }),
            applicationFetch
          ),
        async (acquired) => acquired.runtime.dispose()
      );

      return {
        rpcQuery: setup.trackUtils(
          makeExampleRpcQueryUtils(rpc.client, rpc.runtime, keyPrefix)
        ),
        httpQuery: setup.trackUtils(
          makeExampleHttpQueryUtils(http.client, http.runtime, keyPrefix)
        ),
      };
    },
    {
      defaultOptions: {
        mutations: { retry: false },
        queries: { retry: false, staleTime: 60_000 },
      },
    }
  );

  const { rpcQuery, httpQuery } = resources;

  return {
    keyPrefix,
    httpQuery,
    invalidateUsers: async () => {
      await Promise.all([
        queryClient.invalidateQueries(rpcQuery.users.queryFilter()),
        queryClient.invalidateQueries(httpQuery.users.queryFilter()),
      ]);
    },
    dispose,
    queryClient,
    rpcQuery,
  };
};

export const reportCleanupFailure = async (
  cleanup: Promise<void>
): Promise<void> => {
  try {
    await cleanup;
  } catch (error) {
    console.error("Start resource cleanup failed", error);
  }
};
