import type { QueryFunction, QueryFunctionContext } from "@tanstack/query-core";
import type * as Cause from "effect/Cause";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

import type { RuntimeOptions } from "./configure";
import type { JsonValue, RunPromiseExit } from "./types";

export type RuntimeKeyEncoder = (input: unknown) => unknown;

export type UnaryQueryOperation = "call" | "query" | "infinite" | "mutation";

export type StreamQueryOperation = "live" | "streamed";

export interface OperationErrors {
  readonly config: (
    code: "UnsupportedQueryHash" | "InvalidMaxChunks" | "InvalidRefetchMode",
    message: string
  ) => Error;
  readonly execution: (
    operation: UnaryQueryOperation | StreamQueryOperation,
    cause: Cause.Cause<unknown>
  ) => Error;
  readonly emptyStream: () => Error;
}

export type OperationInput =
  | { readonly _tag: "Inputless" }
  | {
      readonly _tag: "Input";
      readonly requiresEncoder: boolean;
      readonly cacheable: boolean;

      readonly pageInput: (input: unknown) => unknown;
      readonly prepare: (
        input: unknown,
        encoder: RuntimeKeyEncoder | undefined
      ) =>
        | {
            readonly input: unknown;
            readonly keyValue: JsonValue;
            readonly canonical: true;
          }
        | {
            readonly input: unknown;
            readonly keyValue: unknown;
            readonly canonical?: false | undefined;
          };
      readonly invalidKey: (cause: unknown) => Error;
    };

export interface OperationIdentity {
  readonly id: string;
  readonly path: readonly string[];
  readonly errors: OperationErrors;

  readonly takeOptions: (options: RuntimeOptions) => unknown;
}

export interface BufferedOperation extends OperationIdentity {
  readonly invoke: (
    input: unknown,

    options: unknown
  ) => Effect.Effect<unknown, unknown, unknown>;
}

export interface ExecutableOperation<Operation extends string> {
  readonly invoke: BufferedOperation["invoke"];
  readonly errors: {
    readonly execution: (
      operation: Operation,
      cause: Cause.Cause<unknown>
    ) => Error;
  };
}

export type MetadataOperation = ExecutableOperation<"metadata">;

export interface UnaryOperation extends BufferedOperation {
  readonly kind: "Unary";
  readonly input: OperationInput;
  readonly metadata?: MetadataOperation;
}

export interface MutationOperation extends BufferedOperation {
  readonly kind: "Mutation";
}

export interface QueryPreparation {
  readonly identity: readonly JsonValue[];
  readonly options: RuntimeOptions;
  readonly makeQuery: (input: unknown) => QueryFunction;
}

export interface StreamPreparation {
  readonly identity: readonly JsonValue[];
  readonly options: RuntimeOptions;
  readonly makeQuery: (
    input: unknown,
    runner: RunPromiseExit<unknown>,
    requestOptions: unknown
  ) => (context: QueryFunctionContext) => Promise<unknown>;
}

export interface StreamSource {
  readonly identity?: Readonly<Record<string, JsonValue>> | undefined;
  readonly open: (
    input: unknown,
    requestOptions: unknown
  ) => Stream.Stream<unknown, unknown, unknown>;
}

export interface StreamingOperation extends OperationIdentity {
  readonly kind: "Streaming";
  readonly input: OperationInput;
  readonly stream: (sseOptions: unknown) => StreamSource;
}

export type OperationDescription =
  | UnaryOperation
  | MutationOperation
  | StreamingOperation;

export interface TreeErrors<
  Operation extends OperationIdentity = OperationIdentity,
> {
  readonly invalidPrefix: (message: string, cause?: unknown) => Error;
  readonly invalidPath: (operation: Operation) => Error;
  readonly pathCollision: (
    operation: Operation,
    path: readonly string[],
    relation: "collides with" | "duplicates"
  ) => Error;
  readonly unknownEncoder: (id: string, operation?: Operation) => Error;
  readonly missingEncoder: (operation: Operation) => Error;
}
