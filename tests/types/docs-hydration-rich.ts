import {
  defaultShouldDehydrateQuery,
  dehydrate,
  hydrate,
} from "@tanstack/query-core";
import type { QueryClient } from "@tanstack/query-core";
import {
  createContractHydrationRegistry,
  createHttpApiQueryUtils,
  createRpcQueryUtils,
  dehydrateQueries,
  hydrateQueries,
} from "@ueberbrot/effect-api-query";
import { Schema } from "effect";
import {
  HttpApi,
  HttpApiClient,
  HttpApiEndpoint,
  HttpApiGroup,
} from "effect/http-api";
import { Rpc, RpcClient, RpcGroup } from "effect/rpc";

export class Profile extends Schema.Class<
  Profile,
  { readonly brand: unique symbol }
>("Profile")({
  name: Schema.String,
  credits: Schema.BigIntFromString,
  avatar: Schema.Uint8ArrayFromBase64,
}) {
  summary(): string {
    return `${this.name}: ${this.credits} credits`;
  }
}

const profileGroup = RpcGroup.make(
  Rpc.make("profile.read", { success: Profile, error: Schema.String })
);
const profileApi = HttpApi.make("rich").add(
  HttpApiGroup.make("profile").add(
    HttpApiEndpoint.get("read", "/profile", {
      success: Profile,
      error: Schema.String,
    })
  )
);

function profileRpcOptions<E>(
  client: RpcClient.RpcClient.Flat<RpcGroup.Rpcs<typeof profileGroup>, E>
) {
  return createRpcQueryUtils<
    typeof profileGroup,
    readonly ["profile", "rpc"],
    E
  >(profileGroup, {
    client,
    keyPrefix: ["profile", "rpc"],
  }).profile.read.queryOptions({
    retry: false,
    staleTime: 60_000,
    meta: { snapshot: "profile" },
  });
}

function profileHttpOptions(client: HttpApiClient.ForApi<typeof profileApi>) {
  return createHttpApiQueryUtils(profileApi, {
    client,
    keyPrefix: ["profile", "http"],
  }).profile.read.queryOptions({
    retry: false,
    staleTime: 60_000,
    meta: { snapshot: "profile" },
  });
}

const profileRegistry = createContractHydrationRegistry(profileGroup, {
  keyPrefix: ["profile", "rpc"],
});

const sendProfiles = async (queryClient: QueryClient) =>
  JSON.stringify(await dehydrateQueries(queryClient, profileRegistry));

const receiveProfiles = async (queryClient: QueryClient, json: string) =>
  hydrateQueries(queryClient, profileRegistry, JSON.parse(json));

const snapshotProfile = (queryClient: QueryClient): string =>
  JSON.stringify(
    dehydrate(queryClient, {
      shouldDehydrateMutation: () => false,
      shouldDehydrateQuery: (query) =>
        defaultShouldDehydrateQuery(query) &&
        query.state.error === null &&
        query.state.fetchFailureReason === null &&
        query.meta?.["snapshot"] === "profile",
      serializeData: Schema.encodeUnknownSync(Profile),
    })
  );

const hydrateProfile = (queryClient: QueryClient, json: string): void =>
  hydrate(queryClient, JSON.parse(json), {
    defaultOptions: { deserializeData: Schema.decodeUnknownSync(Profile) },
  });

void [sendProfiles, receiveProfiles];
