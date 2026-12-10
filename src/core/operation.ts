import type { QueryFunction } from "@tanstack/query-core";
import type { Cause, Effect, Stream } from "effect";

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

  readonly takeOptions: (options: Record<string, unknown>) => unknown;
}

export interface BufferedOperation extends OperationIdentity {
  readonly invoke: (
    input: unknown,

    options: unknown
  ) => Effect.Effect<unknown, unknown, unknown>;
}

export interface MetadataOperation {
  readonly invoke: BufferedOperation["invoke"];
  readonly errors: {
    readonly execution: (
      operation: "metadata",
      cause: Cause.Cause<unknown>
    ) => Error;
  };
}

export interface UnaryOperation extends BufferedOperation {
  readonly kind: "Unary";
  readonly input: OperationInput;
  readonly prepareMetadata?: (
    options: Record<string, unknown>,
    runPromiseExit: RunPromiseExit<unknown>,
    requestOptions: unknown,
    skipped: boolean
  ) => (input: unknown) => QueryFunction;
}

export interface MutationOperation extends BufferedOperation {
  readonly kind: "Mutation";
}

export interface QueryPreparation {
  readonly identity: readonly JsonValue[];
  readonly options: Record<string, unknown>;
  readonly makeQuery: (input: unknown) => QueryFunction;
}

export interface StreamPreparation {
  readonly identity: readonly JsonValue[];
  readonly options: Record<string, unknown>;
  readonly makeQuery: (
    input: unknown,
    runner: RunPromiseExit<unknown>,
    requestOptions: unknown
  ) => QueryFunction;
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
  readonly invalidPrefix: (reason: "Shape" | "Value", cause?: unknown) => Error;
  readonly invalidPath: (operation: Operation) => Error;
  readonly pathCollision: (
    operation: Operation,
    path: readonly string[],
    relation: "collides with" | "duplicates"
  ) => Error;
  readonly unknownEncoder: (id: string, operation?: Operation) => Error;
  readonly missingEncoder: (operation: Operation) => Error;
}
