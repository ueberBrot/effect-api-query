import type * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Predicate from "effect/Predicate";
import type * as Rpc from "effect/rpc/Rpc";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcSchema from "effect/rpc/RpcSchema";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import { httpContractEndpoints } from "../http/contract";
import {
  classifyHttpEndpoint,
  groupBufferedSuccessesByStatus,
} from "../http/endpoint";
import type { QueryableHttpEndpoint } from "../http/endpoint";
import { isRpcGroup, rpcContractOperations } from "../rpc/contract";
import {
  adaptMembers,
  adaptQueryData,
  adaptStreamedElement,
  adaptWrappedBody,
  protectUnion,
  stripBodylessTransport,
} from "./cached-data-codec";
import type {
  ContractDecodingServices,
  ContractEncodingServices,
  HttpContractHydrationOptions,
  RpcContractHydrationOptions,
} from "./contract-hydration-types";
import {
  buildHydrationRegistry,
  compileHydrationCodec,
  HydrationCodecError,
} from "./hydration";
import type { CompiledHydrationCodec, HydrationRegistry } from "./hydration";
import type { QueryView } from "./inference";
import {
  httpKeyNamespace,
  rpcKeyNamespace,
  utilityOperationKey,
  utilityRootKey,
  viewKey,
} from "./key-layout";
import { freezeMetadata } from "./metadata-query";
import {
  assertJsonEncodable,
  deriveJsonCodec,
  rejectRedacted,
  unencodableSchema,
} from "./schema-json-codec";
import type { JsonValue } from "./types";
import {
  normalizeUtilityKeyPrefix,
  validateUtilityPaths,
} from "./utility-path";

const rpcAllowedViews = new Set(["query", "live", "streamed"]);
const httpAllowedViews = new Set(["query", "metadata", "live", "streamed"]);

const readOwn = (record: Record<string, unknown>, key: string) =>
  Object.hasOwn(record, key) ? record[key] : undefined;

const invalidConfig = (message: string, path?: string, view?: QueryView) =>
  new HydrationCodecError("InvalidContractPath", { message, path, view });

interface ValidatedViews {
  readonly disabled: ReadonlySet<string>;
  readonly metadataHeaders: readonly string[] | undefined;
}

const readMetadataHeaders = (
  config: unknown,
  path?: string
): readonly string[] | undefined => {
  if (config === undefined || config === false) {
    return undefined;
  }

  const invalid = (message: string) => invalidConfig(message, path, "metadata");

  if (!Predicate.isObject(config)) {
    throw invalid(
      "HTTP metadata hydration requires an explicit header allowlist ({ headers: [...] }), a custom codec, or false"
    );
  }

  const keys = Object.getOwnPropertyNames(config);

  if (keys.length !== 1 || keys[0] !== "headers") {
    throw invalid(
      'HTTP metadata hydration config must only specify a "headers" string array'
    );
  }

  const { headers } = config;

  if (!Array.isArray(headers)) {
    throw invalid(
      "HTTP metadata hydration headers must be an array of non-empty header names"
    );
  }

  return Array.from(headers, (header: unknown, index) => {
    if (!Object.hasOwn(headers, index)) {
      throw invalid(
        "HTTP metadata hydration headers must not be a sparse array"
      );
    }

    if (!Predicate.isString(header) || header.trim().length === 0) {
      throw invalid(
        "HTTP metadata hydration headers must be an array of non-empty header names"
      );
    }

    return header;
  });
};

const validateViews = (
  options: Record<string, unknown> | undefined,
  allowed: ReadonlySet<string>
): ValidatedViews => {
  const disabled = new Set<string>();
  let metadataHeaders: readonly string[] | undefined;
  const views = options?.["views"];

  if (views === undefined) {
    return { disabled, metadataHeaders };
  }

  if (!Predicate.isObject(views)) {
    throw invalidConfig("views must be an object of view configurations");
  }

  for (const key of new Set([
    ...Object.getOwnPropertyNames(views),
    ...allowed,
  ])) {
    if (!allowed.has(key)) {
      throw new HydrationCodecError("UnknownPath", {
        message: `Unknown hydration view "${key}"`,
      });
    }

    if (key === "metadata") {
      metadataHeaders = readMetadataHeaders(readOwn(views, key));
      continue;
    }

    const value = views[key];

    if (value === false) {
      disabled.add(key);
    } else if (value !== undefined && value !== true) {
      throw invalidConfig(`Hydration view "${key}" must be a boolean`);
    }
  }

  return { disabled, metadataHeaders };
};

const isWithHeadersValue = (
  value: unknown
): value is HttpApiSchema.withHeaders<unknown, unknown> =>
  Predicate.hasProperty(value, HttpApiSchema.WithHeadersValueTypeId);

const makeAllowedHeadersCodec = (
  allowedHeaders: readonly string[]
): Schema.Top => {
  const allowed = new Set(allowedHeaders.map((name) => name.toLowerCase()));

  const filterHeaders = (record: Readonly<Record<string, string>>) =>
    Object.fromEntries(
      Object.entries(record)
        .map(([name, value]) => [name.toLowerCase(), value] as const)
        .filter(([name]) => allowed.has(name))
    );

  return Schema.Record(Schema.String, Schema.String).pipe(
    Schema.decodeTo(
      Schema.Record(Schema.String, Schema.String),
      SchemaTransformation.transform({
        decode: filterHeaders,
        encode: filterHeaders,
      })
    )
  );
};

const makeMetadataCodec = (
  dataCodec: Schema.Top,
  allowedHeaders: readonly string[],
  status: Schema.Top = Schema.Finite
): Schema.Top =>
  Schema.Struct({
    status,
    data: dataCodec,
    headers: makeAllowedHeadersCodec(allowedHeaders),
  });

const makeInfiniteCodec = (
  pageCodec: Schema.Top,
  pageParamCodec: Schema.Top
): Schema.Top =>
  Schema.Struct({
    pages: Schema.Array(pageCodec),
    pageParams: Schema.Array(pageParamCodec),
  });

const wrapWithHeaders = (
  bodyCodec: Schema.Top,
  headersCodec: Schema.Top,
  type: Schema.toType<HttpApiSchema.WithHeaders<Schema.Top, Schema.Top>>,
  description: "response value" | "stream chunk"
): Schema.Top =>
  Schema.Struct({
    body: adaptWrappedBody(bodyCodec),
    headers: protectUnion(headersCodec),
  }).pipe(
    Schema.decodeTo(
      type,
      SchemaTransformation.transform({
        decode: ({ body, headers }) =>
          HttpApiSchema.withHeaders({ body, headers }),
        encode: (value) => {
          if (!isWithHeadersValue(value)) {
            throw new TypeError(`Expected a WithHeaders ${description}`);
          }

          return { body: value.body, headers: value.headers };
        },
      })
    )
  );

const deriveBufferedMemberCodec = (
  schema: Schema.Top,
  path: string,
  view: QueryView
): Schema.Top => {
  rejectRedacted(schema, path, view);

  if (HttpApiSchema.isWithHeaders(schema)) {
    return wrapWithHeaders(
      deriveBufferedMemberCodec(schema.schema, path, view),
      deriveJsonCodec(schema.headers, path, view),
      Schema.toType(schema),
      "response value"
    );
  }

  if (HttpApiSchema.getEncodeToWithHeadersParts(schema) !== undefined) {
    return deriveJsonCodec(Schema.toType(schema), path, view);
  }

  const stripped = stripBodylessTransport(schema.ast);

  return deriveJsonCodec(
    stripped === schema.ast ? schema : Schema.make<Schema.Top>(stripped),
    path,
    view
  );
};

const deriveHttpBufferedCodec = (
  successes: readonly Schema.Top[],
  path: string,
  view: QueryView
): Schema.Top => {
  const effective =
    successes.length > 0 ? successes : [HttpApiSchema.NoContent];

  const memberCodecs = effective.map((schema) =>
    deriveBufferedMemberCodec(schema, path, view)
  );

  const [first] = memberCodecs;

  return memberCodecs.length === 1 && first !== undefined
    ? adaptQueryData(first)
    : adaptMembers(memberCodecs);
};

const deriveHttpMetadataCodec = (
  successes: ReadonlyMap<number, readonly Schema.Top[]>,
  path: string,
  allowedHeaders: readonly string[]
): Schema.Top => {
  if (successes.size === 1) {
    const [members] = successes.values();

    return makeMetadataCodec(
      deriveHttpBufferedCodec(members ?? [], path, "metadata"),
      allowedHeaders
    );
  }

  return Schema.Union(
    [...successes].map(([status, members]) =>
      makeMetadataCodec(
        deriveHttpBufferedCodec(members, path, "metadata"),
        allowedHeaders,
        Schema.Literal(status)
      )
    )
  );
};

type StreamingHttpEndpoint = Extract<
  QueryableHttpEndpoint,
  { readonly kind: "Streaming" }
>;

const deriveHttpStreamChunk = (
  stream: StreamingHttpEndpoint["stream"],
  path: string,
  view: QueryView
): Schema.Top => {
  if (stream._tag === "StreamNdjson") {
    return deriveJsonCodec(stream.schema, path, view);
  }

  if (
    stream.sseMode === "data" &&
    Predicate.hasProperty(stream.events, "fields") &&
    Predicate.isObject(stream.events.fields) &&
    Predicate.hasProperty(stream.events.fields["data"], "to") &&
    Schema.isSchema(stream.events.fields["data"].to)
  ) {
    const dataCodec = stream.events.fields["data"].to;
    assertJsonEncodable(dataCodec, path, view);

    return dataCodec;
  }

  if (!Schema.isSchema(stream.events)) {
    throw unencodableSchema(path, view);
  }

  return deriveJsonCodec(stream.events, path, view);
};

const deriveHttpStreamCodec = (
  { stream, headers }: StreamingHttpEndpoint,
  path: string,
  view: "live" | "streamed"
): Schema.Top => {
  const chunk = deriveHttpStreamChunk(stream, path, view);

  if (headers !== undefined) {
    const headerCodec = deriveJsonCodec(headers, path, view);

    const wrapped = wrapWithHeaders(
      chunk,
      headerCodec,
      Schema.toType(
        HttpApiSchema.WithHeaders(
          Schema.toType(chunk),
          Schema.toType(headerCodec)
        )
      ),
      "stream chunk"
    );

    return view === "live" ? wrapped : Schema.Array(wrapped);
  }

  return view === "live"
    ? adaptQueryData(chunk)
    : Schema.Array(adaptStreamedElement(chunk));
};

const validateSegments = (
  operations: readonly {
    readonly name: string;
    readonly path: readonly string[];
  }[]
): void => {
  const messages = {
    invalid: "cannot be projected into a hydration key",
    duplicate: "duplicates another operation",
    descendant: "collides with a nested operation",
    parent: "collides with a parent operation",
  };

  validateUtilityPaths(operations, ({ name }, kind) =>
    invalidConfig(`Contract path "${name}" ${messages[kind]}`, name)
  );
};

const readPathsOption = (
  options: Record<string, unknown> | undefined
): Record<string, unknown> => {
  const paths = options?.["paths"];

  if (paths === undefined) {
    return {};
  }

  if (!Predicate.isObject(paths)) {
    throw invalidConfig("paths must be an object keyed by contract dot-paths");
  }

  return paths;
};

const validateContractPaths = (
  operations: readonly { readonly name: string }[],
  paths: Record<string, unknown>
): void => {
  const pathCounts = new Map<string, number>();

  for (const { name: path } of operations) {
    pathCounts.set(path, (pathCounts.get(path) ?? 0) + 1);
  }

  for (const path of Object.getOwnPropertyNames(paths)) {
    const count = pathCounts.get(path);

    if (count === undefined) {
      throw new HydrationCodecError("UnknownPath", { path });
    }

    if (count > 1) {
      throw invalidConfig(
        `HTTP hydration path "${path}" is ambiguous across dotted group and endpoint identifiers`,
        path
      );
    }
  }
};

const readViewOverrides = (
  path: string,
  config: Record<string, unknown>,
  allowed: ReadonlySet<string>
): ReadonlyMap<string, unknown> => {
  const overrides = new Map<string, unknown>();

  for (const key of Object.getOwnPropertyNames(config)) {
    const value = config[key];

    if (value === undefined) {
      continue;
    }

    if (!allowed.has(key)) {
      throw new HydrationCodecError("UnknownPath", {
        path,
        message: `Unsupported hydration view "${key}" for "${path}"`,
      });
    }

    overrides.set(key, value);
  }

  return overrides;
};

const extractInfiniteConfig = (
  path: string,
  infinite: unknown
):
  | { readonly pageParam: Schema.Top; readonly page: Schema.Top | undefined }
  | undefined => {
  if (infinite === undefined || infinite === false) {
    return undefined;
  }

  const config = Predicate.isObject(infinite) ? infinite : {};
  const pageParam = readOwn(config, "pageParam");

  if (!Schema.isSchema(pageParam)) {
    throw invalidConfig(
      `Infinite hydration config for "${path}" requires a pageParam schema`,
      path,
      "infinite"
    );
  }

  const page = readOwn(config, "page");

  if (page !== undefined && !Schema.isSchema(page)) {
    throw invalidConfig(
      `Infinite hydration page override for "${path}" must be a Schema`,
      path,
      "infinite"
    );
  }

  return { pageParam, page };
};

const resolvePathConfigObject = (
  path: string,
  pathConfig: unknown
): Record<string, unknown> | false => {
  if (pathConfig === false) {
    return false;
  }

  if (pathConfig !== undefined && !Predicate.isObject(pathConfig)) {
    throw invalidConfig(
      `Hydration config for "${path}" must be false or a view map`,
      path
    );
  }

  return pathConfig ?? {};
};

const unaryKeys = new Set(["query", "infinite"]);
const metadataKeys = new Set(["query", "metadata", "infinite"]);
const streamKeys = new Set(["live", "streamed"]);

type CodecDerivations =
  | {
      readonly query: (view: "query" | "infinite") => Schema.Top;
      readonly metadata?: (
        customQuery: Schema.Top | undefined,
        allowedHeaders: readonly string[]
      ) => Schema.Top;
    }
  | {
      readonly live: () => Schema.Top;
      readonly streamed: () => Schema.Top;
    };

const configurableViews = (derive: CodecDerivations): ReadonlySet<string> => {
  if ("live" in derive) {
    return streamKeys;
  }

  return derive.metadata === undefined ? unaryKeys : metadataKeys;
};

const compileOperationCodecs = (
  operationPrefix: readonly JsonValue[],
  path: string,
  config: Record<string, unknown>,
  views: ValidatedViews,
  derive: CodecDerivations
): readonly CompiledHydrationCodec[] => {
  const codecs: CompiledHydrationCodec[] = [];
  const overrides = readViewOverrides(path, config, configurableViews(derive));

  const register = (view: QueryView, schema: Schema.Top) => {
    codecs.push(
      compileHydrationCodec(
        viewKey(operationPrefix, view),
        schema,
        view === "metadata" ? freezeMetadata : undefined
      )
    );
  };

  const registerDefault = (
    view: Exclude<QueryView, "infinite" | "metadata">,
    deriveDefault: () => Schema.Top
  ) => {
    const override = overrides.get(view);
    const custom = Schema.isSchema(override) ? override : undefined;

    if (
      custom !== undefined ||
      (override !== false && !views.disabled.has(view))
    ) {
      register(view, custom ?? deriveDefault());
    }

    return custom;
  };

  if ("live" in derive) {
    registerDefault("live", derive.live);
    registerDefault("streamed", derive.streamed);

    return codecs;
  }

  const customQuery = registerDefault("query", () => derive.query("query"));
  const deriveMetadata = derive.metadata;

  if (deriveMetadata !== undefined) {
    const metadataOverride = overrides.get("metadata");

    if (Schema.isSchema(metadataOverride)) {
      register("metadata", metadataOverride);
    } else {
      const allowedHeaders =
        metadataOverride === undefined
          ? views.metadataHeaders
          : readMetadataHeaders(metadataOverride, path);

      if (allowedHeaders !== undefined) {
        register("metadata", deriveMetadata(customQuery, allowedHeaders));
      }
    }
  }

  const infinite = extractInfiniteConfig(path, overrides.get("infinite"));

  if (infinite !== undefined) {
    register(
      "infinite",
      makeInfiniteCodec(
        infinite.page ?? customQuery ?? derive.query("infinite"),
        infinite.pageParam
      )
    );
  }

  return codecs;
};

const rpcCodecDerivations = (
  rpc: Rpc.AnyWithProps,
  path: string
): CodecDerivations => {
  const { successSchema } = rpc;

  if (RpcSchema.isStreamSchema(successSchema)) {
    const chunk = successSchema.success;

    return {
      live: () => adaptQueryData(deriveJsonCodec(chunk, path, "live")),
      streamed: () =>
        Schema.Array(
          adaptStreamedElement(deriveJsonCodec(chunk, path, "streamed"))
        ),
    };
  }

  return {
    query: (view) => adaptQueryData(deriveJsonCodec(successSchema, path, view)),
  };
};

interface ContractRegistryOperation {
  readonly name: string;
  readonly path: readonly string[];
  readonly derive: CodecDerivations;
}

const buildContractRegistry = (
  options: Record<string, unknown> | undefined,
  contract: {
    readonly allowedViews: ReadonlySet<string>;
    readonly namespace: readonly string[];
    readonly operations: () => readonly ContractRegistryOperation[];
  }
): HydrationRegistry<unknown, unknown> => {
  const keyPrefix = normalizeUtilityKeyPrefix(
    options,
    (message, cause) =>
      new HydrationCodecError("InvalidKeyPrefix", { message, cause })
  );

  const views = validateViews(options, contract.allowedViews);
  const paths = readPathsOption(options);
  const operations = contract.operations();

  validateSegments(operations);
  validateContractPaths(operations, paths);

  const rootPrefix = utilityRootKey(keyPrefix, contract.namespace);

  const failures: HydrationCodecError[] = [];

  const codecs = operations.flatMap(({ name, path, derive }) => {
    try {
      const config = resolvePathConfigObject(name, readOwn(paths, name));

      if (config === false) {
        return [];
      }

      return compileOperationCodecs(
        utilityOperationKey(rootPrefix, path),
        name,
        config,
        views,
        derive
      );
    } catch (error) {
      if (error instanceof HydrationCodecError) {
        failures.push(error);

        return [];
      }

      throw error;
    }
  });

  const [first] = failures;

  if (first !== undefined && failures.length === 1) {
    throw first;
  }

  if (first !== undefined) {
    throw new HydrationCodecError(first.code, {
      path: first.path,
      view: first.view,
      message: [
        ...failures.map(({ message }) => message),
        "Each line names the first view that fails. Other views of the same operation can fail too.",
      ].join("\n"),
      cause: new AggregateError(
        failures,
        "Several operations have no JSON codec"
      ),
    });
  }

  return buildHydrationRegistry(codecs);
};

const buildRpcContractRegistry = (
  group: RpcGroup.RpcGroup<Rpc.Any>,
  options: Record<string, unknown> | undefined
): HydrationRegistry<unknown, unknown> =>
  buildContractRegistry(options, {
    allowedViews: rpcAllowedViews,
    namespace: rpcKeyNamespace,
    operations: () =>
      rpcContractOperations(group).map(({ tag, path, rpc }) => ({
        name: tag,
        path,
        derive: rpcCodecDerivations(rpc, tag),
      })),
  });

const httpCodecDerivations = (
  classified: QueryableHttpEndpoint,
  path: string
): CodecDerivations =>
  classified.kind === "Streaming"
    ? {
        live: () => deriveHttpStreamCodec(classified, path, "live"),
        streamed: () => deriveHttpStreamCodec(classified, path, "streamed"),
      }
    : {
        query: (view) =>
          deriveHttpBufferedCodec(classified.successes, path, view),
        metadata: (customQuery, allowedHeaders) =>
          customQuery === undefined
            ? deriveHttpMetadataCodec(
                groupBufferedSuccessesByStatus(classified.successes),
                path,
                allowedHeaders
              )
            : makeMetadataCodec(customQuery, allowedHeaders),
      };

const buildHttpContractRegistry = (
  api: HttpApi.Top,
  options: Record<string, unknown> | undefined
): HydrationRegistry<unknown, unknown> =>
  buildContractRegistry(options, {
    allowedViews: httpAllowedViews,
    namespace: httpKeyNamespace(api.identifier),
    operations: () =>
      httpContractEndpoints(api).flatMap(({ endpoint, path }) => {
        const classified = classifyHttpEndpoint(endpoint);

        if (
          classified === undefined ||
          classified.kind === "Mutation" ||
          classified.kind === "ContradictoryMultipart"
        ) {
          return [];
        }

        const name = path.join(".");

        return [
          {
            name,
            path,
            derive: httpCodecDerivations(classified, name),
          },
        ];
      }),
  });

const isHttpApi = (
  value: RpcGroup.Any | HttpApi.Constraint
): value is HttpApi.Top =>
  Predicate.hasProperty(value, "groups") &&
  Predicate.isObject(value.groups) &&
  Predicate.hasProperty(value, "identifier") &&
  Predicate.isString(value.identifier);

/** Derives a hydration codec registry directly from an Effect `RpcGroup` contract. */
export function createContractHydrationRegistry<Group extends RpcGroup.Any>(
  contract: Group,
  options?: undefined
): HydrationRegistry<
  ContractDecodingServices<Group, undefined>,
  ContractEncodingServices<Group, undefined>
>;

export function createContractHydrationRegistry<
  Group extends RpcGroup.Any,
  const Options extends object | undefined,
>(
  contract: Group,
  options: Options &
    NoInfer<
      Options extends undefined
        ? undefined
        : RpcContractHydrationOptions<Group, Options>
    >
): HydrationRegistry<
  ContractDecodingServices<Group, Options>,
  ContractEncodingServices<Group, Options>
>;

/** Derives a hydration codec registry directly from an Effect `HttpApi` contract. */
export function createContractHydrationRegistry<Api extends HttpApi.Constraint>(
  contract: Api,
  options?: undefined
): HydrationRegistry<
  ContractDecodingServices<Api, undefined>,
  ContractEncodingServices<Api, undefined>
>;

export function createContractHydrationRegistry<
  Api extends HttpApi.Constraint,
  const Options extends object | undefined,
>(
  contract: Api,
  options: Options &
    NoInfer<
      Options extends undefined
        ? undefined
        : HttpContractHydrationOptions<Api, Options>
    >
): HydrationRegistry<
  ContractDecodingServices<Api, Options>,
  ContractEncodingServices<Api, Options>
>;

export function createContractHydrationRegistry(
  contract: RpcGroup.Any | HttpApi.Constraint,
  options?: Record<string, unknown>
): HydrationRegistry<unknown, unknown> {
  if (options !== undefined && !Predicate.isObject(options)) {
    throw invalidConfig("Contract hydration options must be an object");
  }

  if (isRpcGroup(contract)) {
    return buildRpcContractRegistry(contract, options);
  }

  if (isHttpApi(contract)) {
    return buildHttpContractRegistry(contract, options);
  }

  throw new TypeError("Expected an Effect RpcGroup or HttpApi contract");
}
