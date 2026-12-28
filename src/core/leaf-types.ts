import type { InfiniteData } from "@tanstack/query-core";
import type * as Stream from "effect/Stream";

import type { PreparedInput } from "./prepared-input";
import type { LeafQueryFilter, StreamedFilterPolicy } from "./query-filter";
import type {
  DirectArgs,
  DirectCall,
  InfiniteQueryBuilder,
  JsonValue,
  KeyBuilder,
  LivePolicyOptions,
  MetadataData,
  MutationBuilder,
  QueryData,
  StreamedPolicyOptions,
  UnaryQueryBuilder,
  ViewQueryKey,
} from "./types";

/** What an adapter knows about one operation. Core derives every builder type from it. */
export interface OperationTypes {
  /** The operation prefix. Core appends the view name. */
  readonly key: readonly JsonValue[];
  readonly input: unknown;
  readonly inputless: boolean;
  /** The typed errors of the operation and the package. An interceptor or a retired owner can add others. */
  readonly error: unknown;
  /** Request options that are not part of the key. */
  readonly requestOptions: unknown;
}

export interface BufferedOperationTypes extends OperationTypes {
  /** The raw success value. Core maps `undefined` to `null` for cached views. */
  readonly success: unknown;
  /** Failures of a page after the first, including rejected page input. */
  readonly pageError: unknown;
}

export interface MetadataOperationTypes extends BufferedOperationTypes {
  readonly metadataError: unknown;
}

export interface StreamOperationTypes extends OperationTypes {
  readonly element: unknown;
  /** `error` plus the failure of a stream that ends without an element. */
  readonly liveError: unknown;
  /** Request options that are part of the key, or `unknown` when there are none. */
  readonly keyOptions: unknown;
}

/** One cached view of an operation. Its key and options builders read the same record. */
export interface ViewTypes {
  readonly name: string;
  readonly data: unknown;
  readonly error: unknown;
  readonly slots: readonly unknown[];
  readonly policy: unknown;
}

export type ViewKeyPrefix<
  Operation extends OperationTypes,
  Name extends string,
> = readonly [...Operation["key"], Name];

export type ViewKey<
  Operation extends OperationTypes,
  V extends ViewTypes,
> = ViewQueryKey<
  ViewKeyPrefix<Operation, V["name"]>,
  Operation["inputless"],
  V["data"],
  V["error"],
  V["slots"]
>;

export type ViewKeyBuilder<
  Operation extends OperationTypes,
  V extends ViewTypes,
> = KeyBuilder<
  Operation["input"],
  ViewKey<Operation, V>,
  Operation["inputless"],
  V["policy"]
>;

export type ViewOptionsBuilder<
  Operation extends OperationTypes,
  V extends ViewTypes,
> = UnaryQueryBuilder<
  Operation["input"],
  V["data"],
  V["error"],
  ViewKey<Operation, V>,
  ViewKeyPrefix<Operation, V["name"]>,
  Operation["requestOptions"] & V["policy"],
  Operation["inputless"]
>;

/** The builders of an operation that can only be called or used as a mutation. */
export interface MutationLeaf<
  Operation extends BufferedOperationTypes,
  ClientEffect,
  DirectInput = Operation["input"],
> {
  /** Runs the operation through the leaf's runtime and returns its raw success value. */
  readonly call: DirectCall<
    DirectInput,
    Operation["inputless"],
    Operation["success"],
    Operation["requestOptions"]
  >;

  /** Returns the client Effect with its original errors. A Layer-owned tree provides its services. */
  readonly effect: (
    ...args: DirectArgs<
      DirectInput,
      Operation["inputless"],
      Operation["requestOptions"]
    >
  ) => ClientEffect;

  /** Returns the immutable key prefix for this operation. */
  readonly key: () => Operation["key"];

  /** Returns the immutable key shared by every mutation of this operation. */
  readonly mutationKey: () => ViewKeyPrefix<Operation, "mutation">;

  /** Builds fresh Query Core mutation options without binding variables. */
  readonly mutationOptions: MutationBuilder<
    Operation["success"],
    Operation["error"],
    Operation["input"],
    ViewKeyPrefix<Operation, "mutation">,
    Operation["requestOptions"]
  >;
}

export interface QueryView<Operation extends BufferedOperationTypes> {
  readonly name: "query";
  readonly data: QueryData<Operation["success"]>;
  readonly error: Operation["error"];
  readonly slots: [];
  readonly policy: unknown;
}

export interface InfiniteView<Operation extends BufferedOperationTypes> {
  readonly name: "infinite";
  readonly data: InfiniteData<QueryData<Operation["success"]>>;
  readonly error: Operation["pageError"];
  readonly slots: [];
  readonly policy: unknown;
}

/** The builders of a buffered operation that can be cached. */
export interface QueryLeaf<
  Operation extends BufferedOperationTypes,
  ClientEffect,
  Name extends "query" | "infinite" | "metadata" = "query" | "infinite",
> extends MutationLeaf<
  Operation,
  ClientEffect,
  Operation["input"] | PreparedInput<Operation["input"]>
> {
  /** Builds native filters for this operation. */
  readonly queryFilter: LeafQueryFilter<
    Operation["input"],
    Operation["inputless"],
    Name
  >;

  /** Builds a semantic, data-tagged query key from constructor input. */
  readonly queryKey: ViewKeyBuilder<Operation, QueryView<Operation>>;

  /** Builds fresh Query Core query options from constructor input or `skipToken`. */
  readonly queryOptions: ViewOptionsBuilder<Operation, QueryView<Operation>>;

  /** Builds a semantic, data-tagged infinite-query key from constructor input. */
  readonly infiniteKey: ViewKeyBuilder<Operation, InfiniteView<Operation>>;

  /** Builds fresh Query Core infinite-query options from a page-input mapper or `skipToken`. */
  readonly infiniteOptions: InfiniteQueryBuilder<
    Operation["input"],
    QueryData<Operation["success"]>,
    Operation["pageError"],
    ViewKeyPrefix<Operation, "infinite">,
    Operation["requestOptions"],
    Operation["inputless"]
  >;
}

export interface MetadataView<Operation extends MetadataOperationTypes> {
  readonly name: "metadata";
  readonly data: MetadataData<Operation["success"]>;
  readonly error: Operation["metadataError"];
  readonly slots: [];
  readonly policy: unknown;
}

/** A cacheable operation whose response metadata has its own view. */
export interface MetadataLeaf<
  Operation extends MetadataOperationTypes,
  ClientEffect,
> extends QueryLeaf<
  Operation,
  ClientEffect,
  "query" | "infinite" | "metadata"
> {
  /** Builds a semantic key for the view with response status and headers. */
  readonly metadataKey: ViewKeyBuilder<Operation, MetadataView<Operation>>;

  /** Builds query options that also cache the response status and headers. */
  readonly metadataOptions: ViewOptionsBuilder<
    Operation,
    MetadataView<Operation>
  >;
}

export interface LiveView<Operation extends StreamOperationTypes> {
  readonly name: "live";
  readonly data: QueryData<Operation["element"]>;
  readonly error: Operation["liveError"];
  readonly slots: unknown extends Operation["keyOptions"]
    ? [unknown?]
    : [unknown];
  readonly policy: Operation["keyOptions"] & LivePolicyOptions;
}

export interface StreamedView<Operation extends StreamOperationTypes> {
  readonly name: "streamed";
  readonly data: readonly Operation["element"][];
  readonly error: Operation["error"];
  readonly slots: [unknown];
  readonly policy: Operation["keyOptions"] & StreamedPolicyOptions;
}

/** The builders of a streaming operation. */
export interface StreamLeaf<
  Operation extends StreamOperationTypes,
  ClientStream = Stream.Stream<Operation["element"], unknown, unknown>,
> {
  /** Returns the immutable key prefix for this operation. */
  readonly key: () => Operation["key"];

  /** Builds native filters for this streaming operation. */
  readonly queryFilter: LeafQueryFilter<
    Operation["input"],
    Operation["inputless"],
    "live" | "streamed",
    {
      readonly live: LiveView<Operation>["policy"] & object;
      readonly streamed: StreamedFilterPolicy<
        StreamedView<Operation>["policy"]
      > &
        object;
    }
  >;

  /** Builds a semantic key for the latest-value view of the stream. */
  readonly liveKey: ViewKeyBuilder<Operation, LiveView<Operation>>;

  /** Builds latest-value query options. */
  readonly liveOptions: ViewOptionsBuilder<Operation, LiveView<Operation>>;

  /** Builds a semantic key for the accumulated view of the stream. */
  readonly streamedKey: ViewKeyBuilder<Operation, StreamedView<Operation>>;

  /** Builds accumulated streamed-query options with Query Core refetch semantics. */
  readonly streamedOptions: ViewOptionsBuilder<
    Operation,
    StreamedView<Operation>
  >;

  /** Returns the decoded client Stream with its original errors and services. */
  readonly toStream: (
    ...args: DirectArgs<
      Operation["input"] | PreparedInput<Operation["input"]>,
      Operation["inputless"],
      Operation["requestOptions"] & Operation["keyOptions"]
    >
  ) => ClientStream;
}
