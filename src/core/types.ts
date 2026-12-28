import type {
  DataTag,
  InfiniteData,
  InfiniteQueryObserverOptions,
  InitialDataFunction,
  MutationObserverOptions,
  NonUndefinedGuard,
  QueryFunction,
  QueryKey,
  QueryObserverOptions,
  SkipToken,
} from "@tanstack/query-core";
import type * as Effect from "effect/Effect";
import type * as Exit from "effect/Exit";
import type * as Redacted from "effect/Redacted";
import type * as Types from "effect/Types";

import type { PreparedInput } from "./prepared-input";

export type JsonPrimitive = boolean | null | number | string;

/** An immutable JSON value accepted in cache keys. */
export type JsonValue =
  | JsonPrimitive
  | { readonly [key: string]: JsonValue }
  | readonly JsonValue[];

/** A non-empty readonly tuple of JSON-safe values used to namespace cache keys. */
export type KeyPrefix = readonly [JsonValue, ...JsonValue[]];

/** An optional key prefix: either omitted (`readonly []`) or a non-empty tuple. */
export type OptionalKeyPrefix = readonly [] | KeyPrefix;

export type KeyPrefixOption<Prefix extends OptionalKeyPrefix> = [
  Prefix,
] extends [readonly []]
  ? { readonly keyPrefix?: never }
  : {
      /** A non-empty JSON-safe tuple that namespaces every generated key. */
      readonly keyPrefix: Prefix;
    };

export type IsInputless<Input> = void extends Input ? true : false;

export type QueryData<A> = undefined extends A
  ? Exclude<A, undefined | void> | null
  : A;

/** Runs an Effect and returns its Exit, optionally forwarding an abort signal. */
export type RunPromiseExit<R = never> = <A, E>(
  effect: Effect.Effect<A, E, R>,
  options?: { readonly signal?: AbortSignal }
) => Promise<Exit.Exit<A, E>>;

/** Runs an Effect directly or through a runtime object such as a `ManagedRuntime` with `ER = never`. */
export type RuntimeInput<R = never> =
  | RunPromiseExit<R>
  | { readonly runPromiseExit: RunPromiseExit<R> };

/** Requires encoders only when eligible requests need an override. */
export type KeyEncoderRequirement<Eligible, Required, Encoders> = [
  Eligible,
] extends [never]
  ? { readonly keyEncoders?: never }
  : [Required] extends [never]
    ? {
        /** Overrides synchronous semantic encoding for selected requests. */
        readonly keyEncoders?: Encoders;
      }
    : {
        /** Supplies safe synchronous cache identity for requests requiring an encoder. */
        readonly keyEncoders: Encoders;
      };

/** Requires a custom runtime when client-side Schema services remain. */
export type RunnerRequirement<Services> = [Services] extends [never]
  ? {
      /** Overrides service-free execution; defaults to `Effect.runPromiseExit`. */
      readonly runtime?: RuntimeInput;
    }
  : {
      /** Runs Effects that retain client-side Schema services. */
      readonly runtime: RuntimeInput<Services>;
    };

export declare const utilityPaths: unique symbol;

export type ParentPrefixes<
  Path extends string,
  Prefix extends string = "",
> = Path extends `${infer Head}.${infer Tail}`
  ? | (Prefix extends "" ? Head : `${Prefix}.${Head}`)
    | ParentPrefixes<Tail, Prefix extends "" ? Head : `${Prefix}.${Head}`>
  : never;

export type PathsFromTags<Tags extends string> = Tags | ParentPrefixes<Tags>;

/** Uses the adapter's inputless proof to determine key-builder arguments. */
export type KeyBuilder<Input, Key, Inputless extends boolean> = [
  Inputless,
] extends [true]
  ? () => Key
  : (options: { readonly input: Input | PreparedInput<Input> }) => Key;

export type PolicyKeyBuilder<Input, Key, Inputless extends boolean, Policy> = [
  Inputless,
] extends [true]
  ? (...policy: BuilderArguments<Policy, Policy>) => Key
  : (options: { readonly input: Input | PreparedInput<Input> } & Policy) => Key;

export type ViewQueryKey<
  OperationKey extends readonly JsonValue[],
  Inputless extends boolean,
  Data,
  Error,
  PolicySlots extends readonly unknown[] = [],
> = DataTag<
  [Inputless] extends [true]
    ? readonly [...OperationKey, ...PolicySlots]
    : readonly [...OperationKey, unknown, ...PolicySlots],
  Data,
  Error
>;

export type DirectArgs<
  Input,
  Inputless extends boolean,
  AdapterOptions = unknown,
> = [Inputless] extends [true]
  ? [options?: AdapterOptions & { readonly input?: never }]
  : [options: AdapterOptions & { readonly input: Input }];

export type DirectCall<
  Input,
  Inputless extends boolean,
  Success,
  AdapterOptions = unknown,
> = (
  ...args: DirectArgs<
    Input,
    Inputless,
    AdapterOptions & { readonly signal?: AbortSignal | undefined }
  >
) => Promise<Success>;

export type OwnedQueryOption =
  | "queryFn"
  | "queryKey"
  | "queryKeyHashFn"
  | "queryHash";

export type OwnedMutationOption = "mutationFn" | "mutationKey";

export type StreamRefetchMode = "append" | "replace" | "reset";

export type LivePolicyOptions = {
  /**
   * Publish the first snapshot immediately. The first pending snapshot starts a fixed
   * timer in milliseconds; replacements do not restart it. Publish the latest pending
   * snapshot when the timer runs. Event-loop scheduling can delay publication.
   */
  readonly coalesceMs?: number | undefined;
};

export type StreamedPolicyOptions = {
  /** Controls whether a refetch clears, appends to, or replaces accumulated data. */
  readonly refetchMode?: StreamRefetchMode | undefined;
  /** Keeps the newest elements, or retains the complete history when explicitly unbounded. */
  readonly maxChunks: number | "unbounded";
  /** Publishes the first element immediately, then ordered batches; defaults to one. */
  readonly publicationBatchSize?: number | undefined;
  /** Flushes a partial batch after this many milliseconds; omitted means count-only. */
  readonly publicationMaxWaitMs?: number | undefined;
};

export type WithDefinedInitialData<Options, Data> = Omit<
  Options,
  "initialData"
> & {
  readonly initialData:
    | NonUndefinedGuard<Data>
    | (() => NonUndefinedGuard<Data>);
};

export type WithUndefinedInitialData<Options, Data> = Omit<
  Options,
  "initialData"
> & {
  readonly initialData?:
    | undefined
    | InitialDataFunction<NonUndefinedGuard<Data>>
    | NonUndefinedGuard<Data>;
};

export type QueryInput<
  Data,
  Error,
  Selected,
  Key extends QueryKey,
  AdapterOptions = unknown,
> = Omit<
  QueryObserverOptions<Data, Error, Selected, Data, Key>,
  OwnedQueryOption
> &
  AdapterOptions;

export type GeneratedQueryFunction<
  Data,
  Key extends QueryKey,
> = QueryFunction<Data> & QueryFunction<Data, Key>;

export type QueryOptions<
  Data,
  Error,
  Selected,
  Key extends QueryKey,
  Fn = GeneratedQueryFunction<Data, Key>,
> = QueryInput<Data, Error, Selected, Key> & {
  readonly queryFn: Fn;
  readonly queryKey: Key;
};

export type ConditionalQueryOptions<
  Data,
  Error,
  Selected,
  Key extends QueryKey,
> = QueryOptions<
  Data,
  Error,
  Selected,
  Key,
  GeneratedQueryFunction<Data, Key> | SkipToken
>;

export type InputQueryOptions<
  Input,
  Data,
  Error,
  Selected,
  Key extends QueryKey,
  SkippedKey extends QueryKey,
> = unknown extends Input
  ? ConditionalQueryOptions<Data, Error, Selected, Key | SkippedKey>
  : [Input] extends [SkipToken]
    ? QueryOptions<Data, Error, Selected, SkippedKey, SkipToken>
    : SkipToken extends Input
      ? ConditionalQueryOptions<Data, Error, Selected, Key | SkippedKey>
      : QueryOptions<Data, Error, Selected, Key>;

export type KeysOfUnion<Value> = Value extends unknown ? keyof Value : never;

export type ExactKeys<Actual, Allowed extends PropertyKey> = {
  readonly [Key in Exclude<KeysOfUnion<NonNullable<Actual>>, Allowed>]: never;
};

export type UnionProperty<
  Value,
  Key extends PropertyKey,
> = Value extends unknown
  ? Key extends keyof Value
    ? Value[Key]
    : never
  : never;

export type ExactBuilderOptions<Expected, Supplied> = Expected &
  Supplied & {
    readonly [
      Key in Exclude<
        KeysOfUnion<Supplied>,
        keyof Expected | typeof uninferredBuilderOptions
      >
    ]: string extends Key
      ? UnionProperty<Supplied, Key>
      : number extends Key
        ? UnionProperty<Supplied, Key>
        : never;
  };

export type SuppliedInitialData<Supplied> = "initialData" extends keyof Supplied
  ? undefined extends Supplied["initialData"]
    ? Omit<Supplied, "initialData"> & {
        readonly initialData?: Exclude<Supplied["initialData"], undefined>;
      }
    : Supplied
  : Supplied;

declare const uninferredBuilderOptions: unique symbol;

export interface UninferredBuilderOptions {
  readonly [uninferredBuilderOptions]?: never;
}

export type RetainedQueryOptions<Options> = Pick<
  Options,
  Extract<
    keyof Options,
    | "queryFn"
    | "queryKey"
    | "select"
    | "retry"
    | "retryDelay"
    | "throwOnError"
    | "initialPageParam"
    | "getNextPageParam"
  >
>;

export type SuppliedQueryOptions<Options, Supplied, AdapterOptions> =
  typeof uninferredBuilderOptions extends keyof Supplied
    ? Options
    : RetainedQueryOptions<Options> &
        Omit<SuppliedInitialData<Supplied>, "input" | keyof AdapterOptions>;

export interface InputQueryBuilder<
  Input,
  Data,
  Error,
  Key extends QueryKey,
  SkippedKey extends QueryKey,
  AdapterOptions,
> {
  <
    Selected = Data,
    ActualInput extends Input = Input,
    Supplied extends object = UninferredBuilderOptions,
  >(
    options: ExactBuilderOptions<
      WithDefinedInitialData<
        QueryInput<
          Data,
          Error,
          Selected,
          InputQueryOptions<
            ActualInput,
            Data,
            Error,
            Selected,
            Key,
            SkippedKey
          >["queryKey"],
          AdapterOptions
        >,
        Data
      > & { readonly input: ActualInput },
      Supplied
    >
  ): WithDefinedInitialData<
    SuppliedQueryOptions<
      InputQueryOptions<ActualInput, Data, Error, Selected, Key, SkippedKey>,
      Supplied,
      AdapterOptions
    >,
    Data
  >;
  <
    Selected = Data,
    ActualInput extends Input = Input,
    Supplied extends object = UninferredBuilderOptions,
  >(
    options: ExactBuilderOptions<
      WithUndefinedInitialData<
        QueryInput<
          Data,
          Error,
          Selected,
          InputQueryOptions<
            ActualInput,
            Data,
            Error,
            Selected,
            Key,
            SkippedKey
          >["queryKey"],
          AdapterOptions
        >,
        Data
      > & { readonly input: ActualInput },
      Supplied
    >
  ): SuppliedQueryOptions<
    InputQueryOptions<ActualInput, Data, Error, Selected, Key, SkippedKey>,
    Supplied,
    AdapterOptions
  >;
}

declare const unaryQueryBuilderTypes: unique symbol;

export type UnaryQueryBuilderDescriptor<Builder> =
  typeof unaryQueryBuilderTypes extends keyof Builder
    ? NonNullable<Builder[typeof unaryQueryBuilderTypes]>
    : never;

export type RequiredAdapterKeys<Options> = {
  [Key in keyof Options]-?: Options extends Readonly<Record<Key, Options[Key]>>
    ? Key
    : never;
}[keyof Options];

export type BuilderArguments<Options, AdapterOptions> = [
  RequiredAdapterKeys<AdapterOptions>,
] extends [never]
  ? [options?: Options]
  : [options: Options];

export type UnaryQueryBuilder<
  Input,
  Data,
  Error,
  Key extends QueryKey,
  SkippedKey extends QueryKey,
  AdapterOptions = unknown,
  Inputless extends boolean = IsInputless<Input>,
> = UnaryQueryBuilderImpl<
  Input | PreparedInput<Input>,
  Data,
  Error,
  Key,
  SkippedKey,
  AdapterOptions,
  Inputless
> & {
  readonly [unaryQueryBuilderTypes]?: {
    readonly input: Input;
    readonly data: Data;
    readonly error: Error;
    readonly key: Key;
    readonly skippedKey: SkippedKey;
    readonly adapterOptions: (options: AdapterOptions) => void;
    readonly inputless: Inputless;
  };
};

export type UnaryQueryBuilderImpl<
  Input,
  Data,
  Error,
  Key extends QueryKey,
  SkippedKey extends QueryKey,
  AdapterOptions = unknown,
  Inputless extends boolean = IsInputless<Input>,
> = Inputless extends true
  ? {
      <Selected = Data>(
        ...args: [RequiredAdapterKeys<AdapterOptions>] extends [never]
          ? [options?: undefined]
          : [options: never]
      ): RetainedQueryOptions<QueryOptions<Data, Error, Selected, Key>>;
      <Selected = Data, Supplied extends object = UninferredBuilderOptions>(
        options: ExactBuilderOptions<
          WithDefinedInitialData<
            QueryInput<Data, Error, Selected, Key, AdapterOptions>,
            Data
          >,
          Supplied
        >
      ): WithDefinedInitialData<
        SuppliedQueryOptions<
          QueryOptions<Data, Error, Selected, Key>,
          Supplied,
          AdapterOptions
        >,
        Data
      >;
      <Selected = Data, Supplied extends object = UninferredBuilderOptions>(
        ...args: BuilderArguments<
          ExactBuilderOptions<
            WithUndefinedInitialData<
              QueryInput<Data, Error, Selected, Key, AdapterOptions>,
              Data
            >,
            Supplied
          >,
          AdapterOptions
        >
      ): SuppliedQueryOptions<
        QueryOptions<Data, Error, Selected, Key>,
        Supplied,
        AdapterOptions
      >;
    }
  : InputQueryBuilder<SkipToken, Data, Error, Key, SkippedKey, AdapterOptions> &
      InputQueryBuilder<Input, Data, Error, Key, SkippedKey, AdapterOptions> & {
        <Selected = Data, Supplied extends object = UninferredBuilderOptions>(
          options: ExactBuilderOptions<
            WithDefinedInitialData<
              QueryInput<
                Data,
                Error,
                Selected,
                Key | SkippedKey,
                AdapterOptions
              >,
              Data
            > & { readonly input: Input | SkipToken },
            Supplied
          >
        ): WithDefinedInitialData<
          SuppliedQueryOptions<
            ConditionalQueryOptions<Data, Error, Selected, Key | SkippedKey>,
            Supplied,
            AdapterOptions
          >,
          Data
        >;
        <Selected = Data, Supplied extends object = UninferredBuilderOptions>(
          options: ExactBuilderOptions<
            WithUndefinedInitialData<
              QueryInput<
                Data,
                Error,
                Selected,
                Key | SkippedKey,
                AdapterOptions
              >,
              Data
            > & { readonly input: Input | SkipToken },
            Supplied
          >
        ): SuppliedQueryOptions<
          ConditionalQueryOptions<Data, Error, Selected, Key | SkippedKey>,
          Supplied,
          AdapterOptions
        >;
      };

export type InfiniteInput<
  Data,
  Error,
  Selected,
  Key extends QueryKey,
  PageParam,
  AdapterOptions = unknown,
> = Omit<
  InfiniteQueryObserverOptions<Data, Error, Selected, Key, PageParam>,
  OwnedQueryOption
> &
  AdapterOptions;

export type InfiniteOptions<
  Data,
  Error,
  Selected,
  Key extends QueryKey,
  PageParam,
  Fn = QueryFunction<Data, QueryKey, PageParam>,
> = InfiniteInput<Data, Error, Selected, Key, PageParam> & {
  readonly queryFn: Fn;
  readonly queryKey: Key;
};

export type InfiniteQueryKey<
  Input,
  Data,
  Error,
  OperationKey extends readonly JsonValue[],
  PageParam = unknown,
  Inputless extends boolean = IsInputless<Input>,
> = ViewQueryKey<OperationKey, Inputless, InfiniteData<Data, PageParam>, Error>;

export type MappedInfiniteInput<
  Input,
  Data,
  Error,
  OperationKey extends readonly JsonValue[],
  Selected,
  PageParam,
  AdapterOptions,
  Inputless extends boolean,
> = InfiniteInput<
  Data,
  Error,
  Selected,
  InfiniteQueryKey<Input, Data, Error, OperationKey, PageParam, Inputless>,
  PageParam,
  AdapterOptions
> &
  (Inputless extends true
    ? unknown
    : { readonly input: (pageParam: PageParam) => Input });

export type ConditionalInfiniteOptions<
  Data,
  Error,
  Selected,
  Key extends QueryKey,
  PageParam,
> = InfiniteOptions<
  Data,
  Error,
  Selected,
  Key,
  PageParam,
  QueryFunction<Data, QueryKey, PageParam> | SkipToken
>;

export type InfiniteQueryBuilder<
  Input,
  Data,
  Error,
  OperationKey extends readonly JsonValue[],
  AdapterOptions = unknown,
  Inputless extends boolean = IsInputless<Input>,
> = {
  <
    PageParam,
    Selected = InfiniteData<Data, PageParam>,
    Supplied extends object = UninferredBuilderOptions,
  >(
    options: ExactBuilderOptions<
      WithDefinedInitialData<
        MappedInfiniteInput<
          Input,
          Data,
          Error,
          OperationKey,
          Selected,
          PageParam,
          AdapterOptions,
          Inputless
        >,
        InfiniteData<Data, PageParam>
      >,
      Supplied
    >
  ): WithDefinedInitialData<
    SuppliedQueryOptions<
      InfiniteOptions<
        Data,
        Error,
        Selected,
        InfiniteQueryKey<
          Input,
          Data,
          Error,
          OperationKey,
          PageParam,
          Inputless
        >,
        PageParam
      >,
      Supplied,
      AdapterOptions
    >,
    InfiniteData<Data, PageParam>
  >;
  <
    PageParam,
    Selected = InfiniteData<Data, PageParam>,
    Supplied extends object = UninferredBuilderOptions,
  >(
    options: ExactBuilderOptions<
      WithUndefinedInitialData<
        MappedInfiniteInput<
          Input,
          Data,
          Error,
          OperationKey,
          Selected,
          PageParam,
          AdapterOptions,
          Inputless
        >,
        InfiniteData<Data, PageParam>
      >,
      Supplied
    >
  ): SuppliedQueryOptions<
    InfiniteOptions<
      Data,
      Error,
      Selected,
      InfiniteQueryKey<Input, Data, Error, OperationKey, PageParam, Inputless>,
      PageParam
    >,
    Supplied,
    AdapterOptions
  >;
} & (Inputless extends true
  ? unknown
  : {
      <
        PageParam,
        Selected = InfiniteData<Data, PageParam>,
        Supplied extends object = UninferredBuilderOptions,
      >(
        options: ExactBuilderOptions<
          WithDefinedInitialData<
            InfiniteInput<
              Data,
              Error,
              Selected,
              OperationKey,
              PageParam,
              AdapterOptions
            >,
            InfiniteData<Data, PageParam>
          > & { readonly input: SkipToken },
          Supplied
        >
      ): WithDefinedInitialData<
        SuppliedQueryOptions<
          InfiniteOptions<
            Data,
            Error,
            Selected,
            OperationKey,
            PageParam,
            SkipToken
          >,
          Supplied,
          AdapterOptions
        >,
        InfiniteData<Data, PageParam>
      >;
      <
        PageParam,
        Selected = InfiniteData<Data, PageParam>,
        Supplied extends object = UninferredBuilderOptions,
      >(
        options: ExactBuilderOptions<
          WithUndefinedInitialData<
            InfiniteInput<
              Data,
              Error,
              Selected,
              OperationKey,
              PageParam,
              AdapterOptions
            >,
            InfiniteData<Data, PageParam>
          > & { readonly input: SkipToken },
          Supplied
        >
      ): SuppliedQueryOptions<
        InfiniteOptions<
          Data,
          Error,
          Selected,
          OperationKey,
          PageParam,
          SkipToken
        >,
        Supplied,
        AdapterOptions
      >;
      <
        PageParam,
        Selected = InfiniteData<Data, PageParam>,
        Supplied extends object = UninferredBuilderOptions,
      >(
        options: ExactBuilderOptions<
          WithDefinedInitialData<
            InfiniteInput<
              Data,
              Error,
              Selected,
              | InfiniteQueryKey<
                  Input,
                  Data,
                  Error,
                  OperationKey,
                  PageParam,
                  Inputless
                >
              | OperationKey,
              PageParam,
              AdapterOptions
            >,
            InfiniteData<Data, PageParam>
          > & { readonly input: ((pageParam: PageParam) => Input) | SkipToken },
          Supplied
        >
      ): WithDefinedInitialData<
        SuppliedQueryOptions<
          ConditionalInfiniteOptions<
            Data,
            Error,
            Selected,
            | InfiniteQueryKey<
                Input,
                Data,
                Error,
                OperationKey,
                PageParam,
                Inputless
              >
            | OperationKey,
            PageParam
          >,
          Supplied,
          AdapterOptions
        >,
        InfiniteData<Data, PageParam>
      >;
      <
        PageParam,
        Selected = InfiniteData<Data, PageParam>,
        Supplied extends object = UninferredBuilderOptions,
      >(
        options: ExactBuilderOptions<
          WithUndefinedInitialData<
            InfiniteInput<
              Data,
              Error,
              Selected,
              | InfiniteQueryKey<
                  Input,
                  Data,
                  Error,
                  OperationKey,
                  PageParam,
                  Inputless
                >
              | OperationKey,
              PageParam,
              AdapterOptions
            >,
            InfiniteData<Data, PageParam>
          > & { readonly input: ((pageParam: PageParam) => Input) | SkipToken },
          Supplied
        >
      ): SuppliedQueryOptions<
        ConditionalInfiniteOptions<
          Data,
          Error,
          Selected,
          | InfiniteQueryKey<
              Input,
              Data,
              Error,
              OperationKey,
              PageParam,
              Inputless
            >
          | OperationKey,
          PageParam
        >,
        Supplied,
        AdapterOptions
      >;
    });

export type MutationOptions<
  Data,
  Error,
  Input,
  Key extends QueryKey,
  OnMutateResult,
> = Omit<
  MutationObserverOptions<Data, Error, Input, OnMutateResult>,
  OwnedMutationOption
> & {
  readonly mutationFn: (variables: Input) => Promise<Data>;
  readonly mutationKey: Key;
};

export type MutationBuilder<
  Data,
  Error,
  Input,
  Key extends QueryKey,
  AdapterOptions = unknown,
> = <OnMutateResult = unknown>(
  options?: Omit<
    MutationObserverOptions<Data, Error, Input, OnMutateResult>,
    OwnedMutationOption
  > & { readonly [Key in OwnedMutationOption]?: never } & AdapterOptions
) => MutationOptions<Data, Error, Input, Key, OnMutateResult>;

export type HasSeenType<A, Seen> = Seen extends unknown
  ? Types.Equals<A, Seen>
  : never;

export type Collection =
  | readonly unknown[]
  | ReadonlyMap<unknown, unknown>
  | ReadonlySet<unknown>;

export type CollectionValue<A> =
  A extends ReadonlyMap<infer Key, infer Value>
    ? Key | Value
    : A extends readonly (infer Element)[]
      ? Element
      : A extends ReadonlySet<infer Element>
        ? Element
        : never;

export type ContainsRedacted<A, Seen = never> = 0 extends 1 & A
  ? false
  : A extends object
    ? A extends Redacted.Redacted<unknown>
      ? true
      : [Seen] extends [never]
        ? A extends Collection
          ? ContainsRedacted<CollectionValue<A>, A>
          : true extends {
                readonly [Key in keyof A]: ContainsRedacted<A[Key], A>;
              }[keyof A]
            ? true
            : false
        : true extends HasSeenType<A, Seen>
          ? false
          : A extends Collection
            ? ContainsRedacted<CollectionValue<A>, Seen | A>
            : true extends {
                  readonly [Key in keyof A]: ContainsRedacted<A[Key], Seen | A>;
                }[keyof A]
              ? true
              : false
    : false;

/** Where the services of a leaf's client Effect come from: the caller, or the tree's Layer. */
export type ClientServiceSource = "client" | "layer";

/** Options for disposing a Layer-owned utility tree. */
export interface DisposeOptions {
  /**
   * Milliseconds to wait for in-flight mutations and direct calls before
   * interrupting them, and for the finalizers of interrupted queries and
   * streams. Omit it or pass `Infinity` to wait until all of them finish.
   * Accepts 0 to 2147483647. The finalizers of interrupted mutations and
   * calls, and the Layer release, can still take longer.
   */
  readonly timeoutMs?: number | undefined;
}

/** A utility tree that owns the runtime and client built from its Layer. */
export type LayerOwnedUtils<Utils> = Utils & {
  /**
   * Rejects new executions, interrupts running queries and streams, waits for
   * their finalizers and for in-flight mutations and direct calls, then closes
   * the runtime, the client, and every resource the Layer acquired.
   */
  readonly dispose: (options?: DisposeOptions) => Promise<void>;
  /** Calls `dispose`, so `await using` releases the tree when its scope exits. */
  readonly [Symbol.asyncDispose]: () => Promise<void>;
};
