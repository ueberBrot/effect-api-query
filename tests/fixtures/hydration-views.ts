import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  createContractHydrationRegistry,
  createRpcQueryUtils,
  createHttpApiQueryUtils,
} from "#effect-api-query";
import type { HydrationRegistry } from "#effect-api-query";

import { makeRpcTestClient } from "./effect-rpc";
import { makeUnusedHttpClient } from "./http-client";
import { restoreSnapshot, encodeSnapshot, roundTripJson } from "./hydration";
import { makeHydrationClients } from "./query-cache";

export const Member = Schema.Union([Schema.BigInt, Schema.String]);

const RpcMember = Schema.Union([
  ...Member.members,
  Schema.Undefined,
  Schema.Null,
]);

export const unionGroup = RpcGroup.make(
  Rpc.make("read", { success: RpcMember }),
  Rpc.make("watch", { success: RpcMember, stream: true })
);

export interface UnionHistory {
  readonly earlier: readonly (typeof RpcMember.Type)[];
  readonly last: typeof RpcMember.Type;
}

export const expectedUnionViews = ({ earlier, last }: UnionHistory) => ({
  size: 3,
  query: last ?? null,
  live: last ?? null,
  history: [...earlier, last],
});

export const observeUnionViews = Effect.fnUntraced(function* observeUnionViews(
  { earlier, last }: UnionHistory,
  registry: HydrationRegistry = createContractHydrationRegistry(unionGroup)
) {
  const { server, browser } = yield* makeHydrationClients();

  const client = yield* makeRpcTestClient(unionGroup, {
    read: () => Effect.succeed(last),
    watch: () => Stream.fromIterable([...earlier, last]),
  });

  const { read, watch } = createRpcQueryUtils(unionGroup, { client });
  const query = read.queryOptions();
  const live = watch.liveOptions();
  const history = watch.streamedOptions({ maxChunks: "unbounded" });
  yield* Effect.promise(async () => {
    await server.query(query);
    await server.query(live);
    await server.query(history);
  });
  yield* roundTripJson(registry, server, browser);

  return {
    size: browser.getQueryCache().getAll().length,
    query: browser.getQueryData(query.queryKey),
    live: browser.getQueryData(live.queryKey),
    history: browser.getQueryData(history.queryKey),
  };
}, Effect.scoped);

export const metadataApi = HttpApi.make("meta-headers").add(
  HttpApiGroup.make("docs").add(
    HttpApiEndpoint.get("other", "/other", {
      success: [Schema.String, HttpApiSchema.status("Created")(Schema.Boolean)],
    }),
    HttpApiEndpoint.get("read", "/doc", { success: Schema.String })
  )
);

const permissions = {
  off: false,
  empty: { headers: [] },
  etag: { headers: ["ETag"] },
  version: { headers: ["X-Version"] },
  both: { headers: ["ETag", "X-Version"] },
} as const;

const Global = Schema.Literals(["default", "off", "empty", "etag", "both"]);
const Local = Schema.Literals(["inherit", "off", "empty", "version", "both"]);

export const MetadataCase = Schema.Struct({
  global: Global,
  local: Local,
  etag: Schema.String,
  version: Schema.String,
});

const envelope = (headers: Readonly<Record<string, string>>) => ({
  status: 200,
  data: "doc-body",
  headers,
});

export const expectedMetadata = ({
  global,
  local,
  etag,
  version,
}: typeof MetadataCase.Type) => {
  const target = local === "inherit" ? global : local;
  const enabled = target !== "default" && target !== "off";

  const headers = (suffix: string) => {
    const allowed: Record<string, string> = {};

    if (target === "etag" || target === "both") {
      allowed["etag"] = etag + suffix;
    }

    if (target === "version" || target === "both") {
      allowed["x-version"] = version + suffix;
    }

    return allowed;
  };

  return {
    registered: [enabled, global !== "default" && global !== "off"],
    wire: enabled ? [envelope(headers(""))] : [],
    restored: enabled ? envelope(headers("-incoming")) : undefined,
    frozen: enabled,
  };
};

interface Setting {
  metadata: (typeof permissions)[keyof typeof permissions];
}

interface MetadataOptions {
  views?: Setting;
  paths?: { "docs.read": Setting };
}

export const makeDocumentViews = Effect.fnUntraced(
  function* makeDocumentViews() {
    const client = yield* makeUnusedHttpClient(metadataApi);

    return createHttpApiQueryUtils(metadataApi, { client }).docs;
  }
);

export const observeMetadata = Effect.fnUntraced(function* observeMetadata({
  global,
  local,
  etag,
  version,
}: typeof MetadataCase.Type) {
  const options: MetadataOptions = {};

  if (global !== "default") {
    options.views = { metadata: permissions[global] };
  }

  if (local !== "inherit") {
    options.paths = { "docs.read": { metadata: permissions[local] } };
  }

  const registry = createContractHydrationRegistry(metadataApi, options);
  const { read, other } = yield* makeDocumentViews();
  const key = read.metadataKey();
  const { server, browser } = yield* makeHydrationClients();
  server.setQueryData(
    key,
    envelope({ ETAG: etag, "X-vErSiOn": version, "x-unlisted": "server" })
  );
  const state = yield* encodeSnapshot(registry, server);
  const wire = state.queries.map((query) => query.state.data);

  for (const query of state.queries) {
    query.state.data = envelope({
      eTag: `${etag}-incoming`,
      "X-VERSION": `${version}-incoming`,
      "x-unlisted": "incoming",
    });
  }

  yield* restoreSnapshot(registry, browser, state);
  const restored = browser.getQueryData(key);

  return {
    registered: [registry.matches(key), registry.matches(other.metadataKey())],
    wire,
    restored,
    frozen:
      restored !== undefined &&
      Object.isFrozen(restored) &&
      Object.isFrozen(restored.headers),
  };
});
