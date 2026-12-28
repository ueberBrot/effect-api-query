import type * as HttpApi from "effect/http-api/HttpApi";
import type * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import type * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import type * as Rpc from "effect/rpc/Rpc";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import type * as RpcSchema from "effect/rpc/RpcSchema";
import type * as Schema from "effect/Schema";

import type {
  Endpoints,
  Queryable,
  StreamChunk,
  StreamingEndpoint,
  Success as HttpSuccess,
  SuccessSchema as HttpSuccessSchema,
  Supported,
  SupportedGroups,
} from "../http/types";
import type { RpcsOf, StreamingRpc } from "../rpc/types";
import type { ExactKeys, KeyPrefix, MetadataData, QueryData } from "./types";

export type AnyCodec = Schema.Codec<unknown, unknown, unknown, unknown>;

export type PropOf<Value, Key extends PropertyKey> = Value extends object
  ? Key extends keyof Value
    ? Value[Key]
    : undefined
  : undefined;

export type ExactCodec<Data, Actual> = Actual extends unknown
  ? Actual extends false | undefined
    ? Actual
    : Actual extends Schema.Codec<infer Type, unknown, unknown, unknown>
      ? [Type] extends [Data]
        ? [Data] extends [Type]
          ? Actual
          : never
        : never
      : never
  : never;

export type InfiniteConfigConstraint<PageData, Actual> = Actual extends unknown
  ? Actual extends false | undefined
    ? Actual
    : {
        readonly pageParam: AnyCodec;
        readonly page?: ExactCodec<PageData, PropOf<Actual, "page">>;
      } & ExactKeys<Actual, "pageParam" | "page">
  : never;

export type GuaranteedModifiedKeys<Paths> = [Paths] extends [object]
  ? {
      readonly [Key in keyof Paths & string]: [
        Extract<Paths[Key], undefined>,
      ] extends [never]
        ? Key
        : never;
    }[keyof Paths & string]
  : never;

/** Top-level view toggles for RPC contract hydration registries. */
export interface RpcContractHydrationViews {
  readonly query?: boolean;
  readonly live?: boolean;
  readonly streamed?: boolean;
}

/** Explicit raw response-header allowlist for contract-derived HTTP metadata hydration. */
export interface HttpMetadataHydrationConfig {
  readonly headers: readonly string[];
}

/** Top-level view toggles for HTTP contract hydration registries. */
export interface HttpContractHydrationViews {
  readonly query?: boolean;
  readonly metadata?: false | HttpMetadataHydrationConfig;
  readonly live?: boolean;
  readonly streamed?: boolean;
}

export type ValidateMetadataConfig<Actual> = Actual extends undefined
  ? undefined
  : Actual extends false
    ? false
    : {
        readonly headers: readonly string[];
      } & ExactKeys<Actual, "headers">;

export type PathsConstraint<
  Contract,
  Allowed extends string,
  ActualPaths,
> = ActualPaths extends undefined
  ? undefined
  : {
      readonly [Path in keyof ActualPaths & Allowed]?: PathConfig<
        OperationViews<OperationAt<Contract, Path>>,
        ActualPaths[Path]
      >;
    } & ExactKeys<ActualPaths, Allowed>;

export type ValidateKeyPrefix<Actual> = "keyPrefix" extends keyof Actual
  ? Actual["keyPrefix"] extends KeyPrefix
    ? Actual["keyPrefix"]
    : KeyPrefix
  : KeyPrefix;

export type ValidateViews<
  ActualViews,
  Allowed extends PropertyKey,
> = ActualViews extends undefined
  ? undefined
  : {
      readonly [Key in keyof ActualViews & Allowed]?: Key extends "metadata"
        ? ValidateMetadataConfig<ActualViews[Key]>
        : ActualViews[Key] extends boolean | undefined
          ? ActualViews[Key]
          : boolean;
    } & ExactKeys<ActualViews, Allowed>;

/** Configuration for deriving a hydration registry from an Effect `RpcGroup`. */
export type RpcContractHydrationOptions<
  Group extends RpcGroup.Any,
  Actual = unknown,
> = {
  readonly keyPrefix?: ValidateKeyPrefix<Actual>;
  readonly views?: ValidateViews<
    PropOf<Actual, "views">,
    keyof RpcContractHydrationViews
  >;
  readonly paths?: PathsConstraint<
    Group,
    RpcsOf<Group>["_tag"],
    PropOf<Actual, "paths">
  >;
} & ExactKeys<Actual, "keyPrefix" | "views" | "paths">;

export type HttpContractPaths<Group extends HttpApiGroup.Constraint> =
  Group extends HttpApiGroup.Constraint
    ? Group extends { readonly topLevel: true }
      ? Queryable<Supported<Endpoints<Group>>>["identifier"]
      : `${Group["identifier"]}.${Queryable<Supported<Endpoints<Group>>>["identifier"]}`
    : never;

export type HttpEndpointAtPath<
  Api extends HttpApi.Constraint,
  Path extends string,
> =
  SupportedGroups<Api> extends infer Group
    ? Group extends HttpApiGroup.Constraint
      ? Group extends { readonly topLevel: true }
        ? Extract<
            Queryable<Supported<Endpoints<Group>>>,
            { readonly identifier: Path }
          >
        : Path extends `${Group["identifier"]}.${infer EndpointId}`
          ? Extract<
              Queryable<Supported<Endpoints<Group>>>,
              { readonly identifier: EndpointId }
            >
          : never
      : never
    : never;

export type GroupModifiedEndpointIds<
  Group extends HttpApiGroup.Constraint,
  ModifiedPaths extends string,
> = Group extends { readonly topLevel: true }
  ? ModifiedPaths
  : ModifiedPaths extends `${Group["identifier"]}.${infer EndpointId}`
    ? EndpointId
    : never;

export type UnmodifiedGroupEndpoints<
  Group extends HttpApiGroup.Constraint,
  ModifiedPaths extends string,
> = Group extends HttpApiGroup.Constraint
  ? Exclude<
      Queryable<Supported<Endpoints<Group>>>,
      { readonly identifier: GroupModifiedEndpointIds<Group, ModifiedPaths> }
    >
  : never;

/** Configuration for deriving a hydration registry from an Effect `HttpApi`. */
export type HttpContractHydrationOptions<
  Api extends HttpApi.Constraint,
  Actual = unknown,
> = {
  readonly keyPrefix?: ValidateKeyPrefix<Actual>;
  readonly views?: ValidateViews<
    PropOf<Actual, "views">,
    keyof HttpContractHydrationViews
  >;
  readonly paths?: PathsConstraint<
    Api,
    HttpContractPaths<SupportedGroups<Api>>,
    PropOf<Actual, "paths">
  >;
} & ExactKeys<Actual, "keyPrefix" | "views" | "paths">;

export interface UnaryViews<Data> {
  readonly query: Data;
  readonly infinite: Data;
}

export interface StreamViews<Chunk> {
  readonly live: QueryData<Chunk>;
  readonly streamed: readonly Chunk[];
}

export type ViewConfig<View, Data, Actual> = View extends "infinite"
  ? InfiniteConfigConstraint<Data, Actual>
  : View extends "metadata"
    ? Actual extends { readonly headers: unknown }
      ? ValidateMetadataConfig<Actual>
      : false | ExactCodec<Data, Actual>
    : false | ExactCodec<Data, Actual>;

export type PathConfig<Views, Actual> = Actual extends false | undefined
  ? Actual
  : {
      readonly [View in keyof Views]?: ViewConfig<
        View,
        Views[View],
        PropOf<Actual, View>
      >;
    } & ExactKeys<Actual, keyof Views>;

export type ViewEnabled<Toggles, View> = View extends "infinite"
  ? false
  : View extends "metadata"
    ? PropOf<Toggles, View> extends false | undefined
      ? false
      : true
    : [PropOf<Toggles, View & string>] extends [false]
      ? false
      : true;

export type Inherit<Query, Derived> = Query extends false | undefined
  ? Derived
  : Query;

export type ViewCodecs<View, Override, Derived, Toggles> =
  Override extends false
    ? never
    : Override extends undefined
      ? true extends ViewEnabled<Toggles, View>
        ? Derived
        : never
      : Override extends HttpMetadataHydrationConfig
        ? Derived
        : Override extends { readonly pageParam: infer PageParam }
          ? PageParam | Inherit<PropOf<Override, "page">, Derived>
          : Override;

export type RpcCodec<R extends Rpc.Any> =
  Rpc.SuccessSchema<R> extends RpcSchema.Stream<
    infer Chunk extends Schema.Constraint,
    Schema.Constraint
  >
    ? Chunk
    : Rpc.SuccessSchema<R>;

export type HttpBodyCodec<S> =
  S extends HttpApiSchema.StreamSse<infer Events, Schema.Constraint, unknown>
    ? Events
    : S extends HttpApiSchema.StreamNdjson<
          infer Inner extends Schema.Constraint
        >
      ? Inner
      : S;

export type HttpCodec<S> =
  S extends HttpApiSchema.WithHeaders<infer Body, infer Headers>
    ? HttpBodyCodec<Body> | Headers
    : HttpBodyCodec<S>;

/** The schemas one contract operation derives its views from. */
export type OperationCodecs<Operation> = Operation extends Rpc.Any
  ? RpcCodec<Operation>
  : Operation extends HttpApiEndpoint.ConstraintRequest
    ? HttpCodec<HttpSuccessSchema<Operation>>
    : never;

/** The cached data of every view one contract operation can hydrate. */
export type OperationViews<Operation> = Operation extends Rpc.Any
  ? [StreamingRpc<Operation>] extends [never]
    ? UnaryViews<QueryData<Rpc.Success<Operation>>>
    : StreamViews<Rpc.SuccessChunk<Operation>>
  : Operation extends HttpApiEndpoint.ConstraintRequest
    ? [StreamingEndpoint<Operation>] extends [never]
      ? UnaryViews<QueryData<HttpSuccess<Operation>>> & {
          readonly metadata: MetadataData<HttpSuccess<Operation>>;
        }
      : StreamViews<StreamChunk<HttpSuccess<Operation>>>
    : never;

export type OperationsExcept<
  Contract,
  Paths extends string,
> = Contract extends RpcGroup.Any
  ? Exclude<RpcsOf<Contract>, { readonly _tag: Paths }>
  : Contract extends HttpApi.Constraint
    ? UnmodifiedGroupEndpoints<SupportedGroups<Contract>, Paths>
    : never;

export type OperationAt<
  Contract,
  Path extends string,
> = Contract extends RpcGroup.Any
  ? Extract<RpcsOf<Contract>, { readonly _tag: Path }>
  : Contract extends HttpApi.Constraint
    ? HttpEndpointAtPath<Contract, Path>
    : never;

export type EnabledCodecs<Operation, Toggles> = [Toggles] extends [undefined]
  ? OperationCodecs<Operation>
  : Operation extends unknown
    ? true extends ViewEnabled<Toggles, keyof OperationViews<Operation>>
      ? OperationCodecs<Operation>
      : never
    : never;

export type PathCodecs<Operation, Config, Toggles> = Config extends false
  ? never
  : Config extends undefined
    ? EnabledCodecs<Operation, Toggles>
    : {
        readonly [View in keyof OperationViews<Operation>]: ViewCodecs<
          View,
          PropOf<Config, View>,
          View extends "infinite" | "metadata"
            ? Inherit<PropOf<Config, "query">, OperationCodecs<Operation>>
            : OperationCodecs<Operation>,
          Toggles
        >;
      }[keyof OperationViews<Operation>];

export type OptionsCodecs<Contract, Paths, Toggles> =
  | EnabledCodecs<
      OperationsExcept<
        Contract,
        [Extract<Paths, undefined>] extends [never]
          ? GuaranteedModifiedKeys<Paths>
          : never
      >,
      Toggles
    >
  | (Paths extends object
      ? {
          readonly [Path in keyof Paths & string]: PathCodecs<
            OperationAt<Contract, Path>,
            Paths[Path],
            Toggles
          >;
        }[keyof Paths & string]
      : never);

/** The schemas a contract-derived registry encodes and decodes with. */
export type ContractCodecs<Contract, Options> = Options extends undefined
  ? OperationCodecs<OperationsExcept<Contract, never>>
  : OptionsCodecs<Contract, PropOf<Options, "paths">, PropOf<Options, "views">>;

export type CodecServices<
  Codec,
  Channel extends "DecodingServices" | "EncodingServices",
> = Codec extends Schema.Constraint ? Codec[Channel] : never;

export type ContractDecodingServices<Contract, Options> = CodecServices<
  ContractCodecs<Contract, Options>,
  "DecodingServices"
>;

export type ContractEncodingServices<Contract, Options> = CodecServices<
  ContractCodecs<Contract, Options>,
  "EncodingServices"
>;
