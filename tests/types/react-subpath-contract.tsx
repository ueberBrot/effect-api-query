import { QueryClient } from "@tanstack/query-core";
import {
  createContractHydrationRegistry,
  createRpcQueryUtils,
} from "@ueberbrot/effect-api-query";
import type { QueryOwner } from "@ueberbrot/effect-api-query/advanced";
import {
  createQueryUtilsContext,
  HydrateQueries,
  QueryOwnerProvider,
  useQueryOwner,
} from "@ueberbrot/effect-api-query/react";
import type {
  QueryOwnerProviderProps,
  QueryUtilsContext,
  QueryUtilsProviderProps,
} from "@ueberbrot/effect-api-query/react";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import type { RpcClient } from "effect/rpc";

import type { Assert, Equal } from "./type-assertions.ts";

const group = RpcGroup.make(
  Rpc.make("ping", {
    success: Schema.String,
  })
);
declare const rpcClient: RpcClient.RpcClient<RpcGroup.Rpcs<typeof group>>;
const utils = createRpcQueryUtils(group, { client: rpcClient });
type AppUtils = typeof utils;

const appContext = createQueryUtilsContext<AppUtils>({
  displayName: "AppQueryUtils",
});
appContext satisfies QueryUtilsContext<AppUtils>;

const unnamedContext = createQueryUtilsContext<AppUtils>();
unnamedContext satisfies QueryUtilsContext<AppUtils>;

const { Provider, useQueryUtils } = appContext;

declare const owner: QueryOwner<AppUtils>;
declare const otherOwner: QueryOwner<{ readonly other: true }>;
declare const client: QueryClient;

const ownerElement = (
  <Provider owner={owner}>
    <div />
  </Provider>
);

const ownerWithoutClientElement = (
  <Provider owner={owner} provideQueryClient={false}>
    <div />
  </Provider>
);

const utilsOnlyElement = (
  <Provider utils={utils}>
    <div />
  </Provider>
);

const utilsWithClientElement = (
  <Provider client={client} utils={utils}>
    <div />
  </Provider>
);

const queryOwnerProviderElement = (
  <QueryOwnerProvider owner={owner}>
    <div />
  </QueryOwnerProvider>
);

const queryOwnerProviderNoClient = (
  <QueryOwnerProvider owner={owner} provideQueryClient={false}>
    <div />
  </QueryOwnerProvider>
);

const ownerProps: QueryOwnerProviderProps = {
  owner,
  provideQueryClient: true,
};

const providerOwnerProps: QueryUtilsProviderProps<AppUtils> = {
  owner,
  provideQueryClient: false,
};

const providerUtilsProps: QueryUtilsProviderProps<AppUtils> = {
  utils,
  client,
};

function Consumer() {
  const readUtils = useQueryUtils();
  const readOwner = useQueryOwner();
  true satisfies Assert<Equal<typeof readUtils, AppUtils>>;
  true satisfies Assert<Equal<typeof readOwner, QueryOwner<unknown>>>;
  return null;
}

// @ts-expect-error Provider requires either owner or utils.
const missingBoth = <Provider />;

// @ts-expect-error Provider rejects mixing owner and utils.
const mixedOwnerAndUtils = <Provider owner={owner} utils={utils} />;

// @ts-expect-error Provider rejects passing client in owner mode.
const ownerWithClient = <Provider client={client} owner={owner} />;

const utilsWithProvideQueryClient = (
  // @ts-expect-error Provider rejects provideQueryClient in utils mode.
  <Provider provideQueryClient={false} utils={utils} />
);

// @ts-expect-error Provider enforces owner resource type matches Utils.
const wrongOwnerType = <Provider owner={otherOwner} />;

// @ts-expect-error Provider enforces utils type matches Utils.
const wrongUtilsType = <Provider utils={{ wrong: true }} />;

const registry = createContractHydrationRegistry(group);
const hydrated = (
  <HydrateQueries registry={registry} state={undefined}>
    <div />
  </HydrateQueries>
);

// @ts-expect-error A snapshot cannot be decoded without its registry.
const withoutRegistry = <HydrateQueries state={null} />;
