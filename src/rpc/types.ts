import type { DataTag, QueryKey } from "@tanstack/query-core";
import type {
  Context,
  Effect,
  Layer,
  Schema,
  SchemaAST,
  Stream,
  Types,
} from "effect";
import type { Headers } from "effect/http";
import type { Rpc, RpcClient, RpcGroup, RpcSchema } from "effect/rpc";

import type {
  RpcKeyNamespace,
  UtilityOperationKey,
  UtilityRootKey,
} from "../core/key-layout";
import type { PreparedInput } from "../core/prepared-input";
import type {
  BranchQueryFilter,
  LeafQueryFilter,
  StreamedFilterPolicy,
} from "../core/query-filter";
import type {
  ContainsRedacted,
  DirectArgs,
  DirectCall,
  InfiniteQueryBuilder,
  InfiniteQueryKey,
  UnaryQueryBuilder,
  JsonValue,
  KeyBuilder,
  KeyEncoderRequirement,
  KeyPrefixOption,
  OptionalKeyPrefix,
  PathsFromTags,
  QueryData,
  RunnerRequirement,
  MutationBuilder,
  StreamedPolicyOptions,
  LivePolicyOptions,
  utilityPaths,
} from "../core/types";
import type {
  EffectRpcQueryConfigError,
  EffectRpcQueryEmptyStreamError,
  EffectRpcQueryError,
} from "./errors";

/** Request-local options for unary queries, infinite queries, and mutations. */
export interface UnaryRpcOptions {
  readonly headers?: Headers.Input | undefined;
  readonly context?: Context.Context<never> | undefined;
  /** The generated query or mutation requires the RPC result. */
  readonly discard?: never;
  /** Stream adaptation belongs to the package. */
  readonly asQueue?: never;
  readonly streamBufferSize?: never;
}

/** Request-local options for accumulated-stream and live queries. */
export interface StreamingRpcOptions extends Omit<
  UnaryRpcOptions,
  "streamBufferSize"
> {
  readonly streamBufferSize?: number | undefined;
}

export interface RpcOptionsInput<Options = UnaryRpcOptions> {
  readonly rpcOptions?: Options;
}

/** Converts a normalized RPC payload into a synchronous, JSON-safe key value. */
export type KeyEncoder<R extends Rpc.Any> = (
  payload: Rpc.Payload<R>
) => JsonValue;

export type RpcsOf<Group extends RpcGroup.Any> = RpcGroup.Rpcs<Group>;

export type PayloadSchema<R extends Rpc.Any> =
  R extends Rpc.Rpc<
    infer _Tag,
    infer Payload,
    infer _Success,
    infer _Error,
    infer _Middleware,
    infer _Requires
  >
    ? Payload
    : never;

export type PayloadlessRpc<R extends Rpc.Any> = [
  PayloadSchema<R>["ast"],
] extends [SchemaAST.Void]
  ? true
  : false;

export type StreamingRpc<R extends Rpc.Any> =
  Rpc.SuccessSchema<R> extends RpcSchema.Stream<Schema.Top, Schema.Top>
    ? R
    : never;

export type PayloadBearingRpcs<Group extends RpcGroup.Any> =
  RpcsOf<Group> extends infer R
    ? R extends Rpc.Any
      ? PayloadlessRpc<R> extends true
        ? never
        : R
      : never
    : never;

export type ClientMiddlewareError<R extends Rpc.Any> =
  R extends Rpc.Rpc<
    infer _Tag,
    infer _Payload,
    infer _Success,
    infer _Error,
    infer Middleware,
    infer _Requires
  >
    ? Middleware["~ClientError"]
    : never;

export type RpcFailure<R extends Rpc.Any, ClientError> =
  | Rpc.Error<R>
  | ClientMiddlewareError<R>
  | ClientError;

export type RpcStreamFailure<R extends Rpc.Any, ClientError> =
  | Rpc.ErrorExit<R>
  | ClientMiddlewareError<R>
  | ClientError;

export type RpcStreamQueryError<R extends Rpc.Any, ClientError> =
  | EffectRpcQueryConfigError
  | EffectRpcQueryError<RpcStreamFailure<R, ClientError>>;

export type RpcLiveError<R extends Rpc.Any, ClientError> =
  | EffectRpcQueryEmptyStreamError
  | RpcStreamQueryError<R, ClientError>;

export type Segments<Tag extends string> =
  Tag extends `${infer Head}.${infer Tail}`
    ? readonly [Head, ...Segments<Tail>]
    : readonly [Tag];

export type RpcKey<
  Prefix extends readonly JsonValue[],
  R extends Rpc.Any,
> = UtilityOperationKey<
  UtilityRootKey<Prefix, RpcKeyNamespace>,
  Segments<R["_tag"]>
>;

export type QueryOperationKey<
  Prefix extends readonly JsonValue[],
  R extends Rpc.Any,
> = readonly [...RpcKey<Prefix, R>, "query"];

export type InfiniteOperationKey<
  Prefix extends readonly JsonValue[],
  R extends Rpc.Any,
> = readonly [...RpcKey<Prefix, R>, "infinite"];

export type StreamedOperationKey<
  Prefix extends readonly JsonValue[],
  R extends Rpc.Any,
> = readonly [...RpcKey<Prefix, R>, "streamed"];

export type LiveOperationKey<
  Prefix extends readonly JsonValue[],
  R extends Rpc.Any,
> = readonly [...RpcKey<Prefix, R>, "live"];

export type ConcreteQueryKey<
  Prefix extends readonly JsonValue[],
  R extends Rpc.Any,
  ClientError,
> = DataTag<
  PayloadlessRpc<R> extends true
    ? QueryOperationKey<Prefix, R>
    : readonly [...QueryOperationKey<Prefix, R>, unknown],
  QueryData<Rpc.Success<R>>,
  EffectRpcQueryError<RpcFailure<R, ClientError>>
>;

export type MutationKey<
  Prefix extends readonly JsonValue[],
  R extends Rpc.Any,
> = readonly [...RpcKey<Prefix, R>, "mutation"];

export type QueryOptionsBuilder<
  R extends Rpc.Any,
  Prefix extends readonly JsonValue[],
  ClientError,
> = UnaryQueryBuilder<
  Rpc.PayloadConstructor<R>,
  QueryData<Rpc.Success<R>>,
  EffectRpcQueryError<RpcFailure<R, ClientError>>,
  ConcreteQueryKey<Prefix, R, ClientError>,
  QueryOperationKey<Prefix, R>,
  RpcOptionsInput,
  PayloadlessRpc<R>
>;

export type QueryKeyBuilder<
  R extends Rpc.Any,
  Prefix extends readonly JsonValue[],
  ClientError,
> = KeyBuilder<
  Rpc.PayloadConstructor<R>,
  ConcreteQueryKey<Prefix, R, ClientError>,
  PayloadlessRpc<R>
>;

export type RpcConcreteInfiniteKey<
  Prefix extends readonly JsonValue[],
  R extends Rpc.Any,
  ClientError,
  PageParam = unknown,
> = InfiniteQueryKey<
  Rpc.PayloadConstructor<R>,
  QueryData<Rpc.Success<R>>,
  EffectRpcQueryError<RpcFailure<R, ClientError>>,
  InfiniteOperationKey<Prefix, R>,
  PageParam,
  PayloadlessRpc<R>
>;

export type InfiniteOptionsBuilder<
  R extends Rpc.Any,
  Prefix extends readonly JsonValue[],
  ClientError,
> = InfiniteQueryBuilder<
  Rpc.PayloadConstructor<R>,
  QueryData<Rpc.Success<R>>,
  EffectRpcQueryError<RpcFailure<R, ClientError>>,
  InfiniteOperationKey<Prefix, R>,
  RpcOptionsInput,
  PayloadlessRpc<R>
>;

export type InfiniteKeyBuilder<
  R extends Rpc.Any,
  Prefix extends readonly JsonValue[],
  ClientError,
> = KeyBuilder<
  Rpc.PayloadConstructor<R>,
  RpcConcreteInfiniteKey<Prefix, R, ClientError>,
  PayloadlessRpc<R>
>;

export type StreamedData<R extends Rpc.Any> = readonly Rpc.SuccessChunk<R>[];

export type ConcreteStreamedKey<
  Prefix extends readonly JsonValue[],
  R extends Rpc.Any,
  ClientError,
> = DataTag<
  PayloadlessRpc<R> extends true
    ? readonly [...StreamedOperationKey<Prefix, R>, unknown]
    : readonly [...StreamedOperationKey<Prefix, R>, unknown, unknown],
  StreamedData<R>,
  RpcStreamQueryError<R, ClientError>
>;

export type ConcreteLiveKey<
  Prefix extends readonly JsonValue[],
  R extends Rpc.Any,
  ClientError,
> = DataTag<
  PayloadlessRpc<R> extends true
    ? readonly [...LiveOperationKey<Prefix, R>, unknown?]
    : readonly [...LiveOperationKey<Prefix, R>, unknown, unknown?],
  QueryData<Rpc.SuccessChunk<R>>,
  RpcLiveError<R, ClientError>
>;

export type StreamingQueryBuilder<
  Input,
  Data,
  Error,
  Key extends QueryKey,
  SkippedKey extends QueryKey,
  Policy = unknown,
  Inputless extends boolean = void extends Input ? true : false,
> = UnaryQueryBuilder<
  Input,
  Data,
  Error,
  Key,
  SkippedKey,
  Policy & RpcOptionsInput<StreamingRpcOptions>,
  Inputless
>;

export type StreamedOptionsBuilder<
  R extends Rpc.Any,
  Prefix extends readonly JsonValue[],
  ClientError,
> = StreamingQueryBuilder<
  Rpc.PayloadConstructor<R>,
  StreamedData<R>,
  RpcStreamQueryError<R, ClientError>,
  ConcreteStreamedKey<Prefix, R, ClientError>,
  StreamedOperationKey<Prefix, R>,
  StreamedPolicyOptions,
  PayloadlessRpc<R>
>;

export type LiveOptionsBuilder<
  R extends Rpc.Any,
  Prefix extends readonly JsonValue[],
  ClientError,
> = StreamingQueryBuilder<
  Rpc.PayloadConstructor<R>,
  QueryData<Rpc.SuccessChunk<R>>,
  RpcLiveError<R, ClientError>,
  ConcreteLiveKey<Prefix, R, ClientError>,
  LiveOperationKey<Prefix, R>,
  LivePolicyOptions,
  PayloadlessRpc<R>
>;

export type StreamKeyBuilder<R extends Rpc.Any, Key> =
  PayloadlessRpc<R> extends true
    ? (policy?: LivePolicyOptions) => Key
    : (
        options: {
          readonly input:
            | Rpc.PayloadConstructor<R>
            | PreparedInput<Rpc.PayloadConstructor<R>>;
        } & LivePolicyOptions
      ) => Key;

export type StreamedKeyBuilder<R extends Rpc.Any, Key> =
  PayloadlessRpc<R> extends true
    ? (policy: StreamedPolicyOptions) => Key
    : (
        options: {
          readonly input:
            | Rpc.PayloadConstructor<R>
            | PreparedInput<Rpc.PayloadConstructor<R>>;
        } & StreamedPolicyOptions
      ) => Key;

/** The key and option builders exposed at one streaming RPC path. */
export interface RpcStreamLeaf<
  R extends Rpc.Any,
  Prefix extends readonly JsonValue[],
  ClientError,
> {
  /** Returns the immutable key prefix for this streaming RPC. */
  readonly key: () => RpcKey<Prefix, R>;

  /** Builds native filters for this streaming RPC. */
  readonly queryFilter: LeafQueryFilter<
    Rpc.PayloadConstructor<R>,
    PayloadlessRpc<R>,
    "live" | "streamed",
    {
      readonly live: LivePolicyOptions;
      readonly streamed: StreamedFilterPolicy<StreamedPolicyOptions>;
    }
  >;

  /** Builds a semantic key for the latest-value view of the stream. */
  readonly liveKey: StreamKeyBuilder<
    R,
    ConcreteLiveKey<Prefix, R, ClientError>
  >;

  readonly liveOptions: LiveOptionsBuilder<R, Prefix, ClientError>;

  /** Builds a semantic key for the accumulated view of the stream. */
  readonly streamedKey: StreamedKeyBuilder<
    R,
    ConcreteStreamedKey<Prefix, R, ClientError>
  >;

  /** Builds accumulated streamed-query options with Query Core refetch semantics. */
  readonly streamedOptions: StreamedOptionsBuilder<R, Prefix, ClientError>;
}

export type DirectPayload<R extends Rpc.Any> =
  | Rpc.PayloadConstructor<R>
  | PreparedInput<Rpc.PayloadConstructor<R>>;

/** The key and option builders exposed at one unary RPC path. */
/** Where the services of a leaf's client Effect come from: the caller, or the tree's Layer. */
export type RpcServiceSource = "client" | "layer";

export type RpcLeafEffect<
  R extends Rpc.Any,
  ClientError,
  ServiceSource extends RpcServiceSource,
> = ServiceSource extends "layer"
  ? RpcClient.RpcClient.Result<
      R,
      ClientError,
      false,
      false
    > extends Effect.Effect<infer A, infer E, infer _Services>
    ? Effect.Effect<A, E>
    : never
  : RpcClient.RpcClient.Result<R, ClientError, false, false>;

export interface RpcQueryLeaf<
  R extends Rpc.Any,
  Prefix extends readonly JsonValue[],
  ClientError,
  ServiceSource extends RpcServiceSource = "client",
> {
  /** Runs the RPC through the leaf's runtime and returns its raw success value. */
  readonly call: DirectCall<
    DirectPayload<R>,
    PayloadlessRpc<R>,
    Rpc.Success<R>,
    RpcOptionsInput
  >;

  /** Returns the client Effect for the RPC with its original errors. A Layer-owned tree provides its services. */
  readonly effect: (
    ...args: DirectArgs<DirectPayload<R>, PayloadlessRpc<R>, RpcOptionsInput>
  ) => RpcLeafEffect<R, ClientError, ServiceSource>;

  /** Builds a semantic, data-tagged infinite-query key from constructor input. */
  readonly infiniteKey: InfiniteKeyBuilder<R, Prefix, ClientError>;

  /** Builds fresh Query Core infinite-query options from a page-input mapper or `skipToken`. */
  readonly infiniteOptions: InfiniteOptionsBuilder<R, Prefix, ClientError>;

  /** Returns the immutable key prefix for this RPC. */
  readonly key: () => RpcKey<Prefix, R>;

  /** Returns the immutable key shared by every mutation of this RPC. */
  readonly mutationKey: () => MutationKey<Prefix, R>;

  /** Builds fresh Query Core mutation options without binding variables. */
  readonly mutationOptions: MutationBuilder<
    Rpc.Success<R>,
    EffectRpcQueryError<RpcFailure<R, ClientError>>,
    Rpc.PayloadConstructor<R>,
    MutationKey<Prefix, R>,
    RpcOptionsInput
  >;

  /** Builds native filters for this RPC. */
  readonly queryFilter: LeafQueryFilter<
    Rpc.PayloadConstructor<R>,
    PayloadlessRpc<R>,
    "query" | "infinite"
  >;

  /** Builds a semantic, data-tagged query key from constructor input. */
  readonly queryKey: QueryKeyBuilder<R, Prefix, ClientError>;

  /** Builds fresh Query Core query options from constructor input or `skipToken`. */
  readonly queryOptions: QueryOptionsBuilder<R, Prefix, ClientError>;
}

export type RpcTagEntry<
  R extends Rpc.Any,
  Tag extends string,
> = Tag extends string
  ? {
      readonly path: Tag;
      readonly rpc: R["_tag"] extends Tag ? R : R & { readonly _tag: Tag };
    }
  : never;

export type RpcPathEntry<R extends Rpc.Any> = R extends Rpc.Any
  ? RpcTagEntry<R, R["_tag"]>
  : never;

export type PathHead<Path extends string> =
  Path extends `${infer Head}.${string}` ? Head : Path;

export type PathDescendants<Entry, Head extends string> = Entry extends {
  readonly path: `${Head}.${infer Tail}`;
  readonly rpc: infer R extends Rpc.Any;
}
  ? { readonly path: Tail; readonly rpc: R }
  : never;

export interface PathEntry {
  readonly path: string;
  readonly rpc: Rpc.Any;
}

export type GroupedPathEntries<Entry extends PathEntry> = {
  [Item in Entry as PathHead<Item["path"]>]: Item;
};

export type PathTree<
  Entry extends PathEntry,
  Prefix extends readonly JsonValue[],
  ClientError,
  ServiceSource extends RpcServiceSource = "client",
  Path extends readonly string[] = readonly [],
  Groups extends Record<string, PathEntry> = GroupedPathEntries<Entry>,
  RootKey extends readonly JsonValue[] = UtilityRootKey<
    Prefix,
    RpcKeyNamespace
  >,
> = {
  readonly [Head in keyof Groups & string]: PathDescendants<
    Groups[Head],
    Head
  > extends infer Descendants extends PathEntry
    ? [Descendants] extends [never]
      ? Groups[Head]["rpc"] extends infer R extends Rpc.Any
        ? StreamingRpc<R> extends never
          ? RpcQueryLeaf<R, Prefix, ClientError, ServiceSource>
          : RpcStreamLeaf<R, Prefix, ClientError>
        : never
      : {
          readonly [utilityPaths]?: PathsFromTags<Descendants["path"]>;
          readonly key: () => readonly [...RootKey, ...Path, Head];
          /** Builds native filters for descendant queries. */
          readonly queryFilter: BranchQueryFilter;
        } & PathTree<
          Descendants,
          Prefix,
          ClientError,
          ServiceSource,
          readonly [...Path, Head],
          GroupedPathEntries<Descendants>,
          RootKey
        >
    : never;
};

declare const rpcQueryClientError: unique symbol;

/** A ready tag-keyed or flattened Effect RPC client. */
export type ReadyRpcClient<Rpcs extends Rpc.Any, ClientError = never> =
  // oxlint-disable-next-line typescript/no-generated-empty-object-type
  | RpcClient.RpcClient<Rpcs, ClientError>
  | RpcClient.RpcClient.Flat<Rpcs, ClientError>;

export type ReturnError<Res> =
  Res extends Effect.Effect<infer _A, infer E, infer _R>
    ? E
    : Res extends Stream.Stream<infer _A, infer E, infer _R>
      ? E
      : never;

export type DeclaredRpcError<R extends Rpc.Any> =
  R extends Rpc.Rpc<
    infer _Tag,
    infer _Payload,
    infer Success,
    infer Error,
    infer Middleware,
    infer _Requires
  >
    ? | Error["Type"]
      | Middleware["error"]["Type"]
      | Middleware["~ClientError"]
      | (Success extends RpcSchema.Stream<infer _A, infer StreamError>
          ? StreamError["Type"]
          : never)
    : never;

export type ObjectMethodError<
  Client,
  Tag extends PropertyKey,
> = Tag extends keyof Client
  ? Client[Tag] extends (input: never) => infer Res
    ? ReturnError<Res>
    : never
  : never;

export type FlatMethodError<Client, Tag extends string> = Client extends (
  tag: Tag,
  payload: never
) => infer Res
  ? ReturnError<Res>
  : never;

export type ExtractRpcClientError<Group extends RpcGroup.Any, Client> =
  Client extends RpcClient.RpcClient.Flat<RpcsOf<Group>, infer E>
    ? E
    : Types.Equals<Client, RpcClient.RpcClient<RpcsOf<Group>>> extends true
      ? never
      : RpcsOf<Group> extends infer R
        ? R extends Rpc.Any
          ? Exclude<
              | ObjectMethodError<Client, R["_tag"]>
              | FlatMethodError<Client, R["_tag"]>,
              DeclaredRpcError<R>
            >
          : never
        : never;

/** A utility tree with lazy-memoized frozen leaves projected from the group's dotted RPC tags. */
export type RpcQueryUtils<
  Group extends RpcGroup.Any,
  Prefix extends OptionalKeyPrefix = readonly [],
  ClientError = never,
  ServiceSource extends RpcServiceSource = "client",
> = {
  readonly [rpcQueryClientError]?: ClientError;
  readonly [utilityPaths]?: PathsFromTags<RpcsOf<Group>["_tag"]>;
  /** Returns the immutable root key, including the RPC discriminator. */
  readonly key: () => UtilityRootKey<Prefix, RpcKeyNamespace>;
  /** Builds native filters for descendant queries. */
  readonly queryFilter: BranchQueryFilter;
} & PathTree<RpcPathEntry<RpcsOf<Group>>, Prefix, ClientError, ServiceSource>;

export type NeedsKeyEncoder<R extends Rpc.Any> = [
  PayloadSchema<R>["EncodingServices"],
] extends [never]
  ? PayloadSchema<R>["ast"] extends SchemaAST.Any | SchemaAST.Unknown
    ? false
    : true extends ContainsRedacted<Rpc.Payload<R>>
      ? true
      : false
  : true;

export type RequiredEncoderRpcsFrom<Eligible> = Eligible extends Rpc.Any
  ? NeedsKeyEncoder<Eligible> extends true
    ? Eligible
    : never
  : never;

export type KeyEncodersFrom<
  Eligible extends Rpc.Any,
  Required extends Rpc.Any,
> = ([Required] extends [never]
  ? unknown
  : {
      readonly [R in Required as R["_tag"]]: KeyEncoder<R>;
    }) &
  Partial<{
    readonly [
      R in [Required] extends [never]
        ? Eligible
        : Exclude<Eligible, Required> as R["_tag"]
    ]: KeyEncoder<R>;
  }>;

/** Makes the encoder map optional only when no RPC requires an override. */
export type KeyEncoderOption<Group extends RpcGroup.Any> =
  PayloadBearingRpcs<Group> extends infer Eligible extends Rpc.Any
    ? RequiredEncoderRpcsFrom<Eligible> extends infer Required extends Rpc.Any
      ? KeyEncoderRequirement<
          Eligible,
          Required,
          KeyEncodersFrom<Eligible, Required>
        >
      : never
    : never;

/** Requires a custom runner when client-side Schema services remain. */
export type RpcRunnerOption<Group extends RpcGroup.Any> = RunnerRequirement<
  Rpc.ServicesClient<RpcsOf<Group>>
>;

/** Configuration for deriving a utility tree from an Effect RPC group. */
export type CreateRpcQueryUtilsOptions<
  Group extends RpcGroup.Any,
  Prefix extends OptionalKeyPrefix = readonly [],
  ClientError = never,
> = {
  /** A ready tag-keyed or flat RPC client whose Scope remains owned by the caller. */
  readonly client: ReadyRpcClient<RpcsOf<Group>, ClientError>;
} & KeyPrefixOption<Prefix> &
  KeyEncoderOption<Group> &
  RpcRunnerOption<Group>;

export type CreateRpcQueryUtilsClientOptions<
  Group extends RpcGroup.Any,
  Prefix extends OptionalKeyPrefix,
  Client,
> = {
  /** A ready tag-keyed or flat RPC client whose Scope remains owned by the caller. */
  readonly client: Client;
} & KeyPrefixOption<Prefix> &
  KeyEncoderOption<Group> &
  RpcRunnerOption<Group>;

/** Options passed to `RpcClient.make` when a factory builds the client from a Layer. */
export interface RpcLayerClientOptions {
  readonly spanPrefix?: string | undefined;
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type
  readonly spanAttributes?: Record<string, unknown> | undefined;
  readonly disableTracing?: boolean | undefined;
}

/** Services the Layer must provide to build an RPC client for a group. */
export type RpcLayerServices<Group extends RpcGroup.Any> =
  | RpcClient.Protocol
  | Rpc.MiddlewareClient<RpcsOf<Group>>
  | Rpc.ServicesClient<RpcsOf<Group>>;

/** Configuration for deriving a utility tree that builds and owns its RPC client. */
export type CreateRpcQueryUtilsLayerOptions<
  Group extends RpcGroup.Any,
  Prefix extends OptionalKeyPrefix,
  LayerError,
> = {
  /** Provides the RPC protocol and every service the client needs. */
  readonly layer: Layer.Layer<RpcLayerServices<Group>, LayerError>;
  /** Options for `RpcClient.make`. */
  readonly clientOptions?: RpcLayerClientOptions | undefined;
  readonly client?: never;
  readonly runtime?: never;
} & KeyPrefixOption<Prefix> &
  KeyEncoderOption<Group>;
