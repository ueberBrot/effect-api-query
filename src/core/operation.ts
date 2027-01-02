import type { QueryFunction } from "@tanstack/query-core";
import type * as EffectArray from "effect/Array";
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

/** Turns input into plain wire data. Core canonicalizes it and wraps failures. */
export interface InputCodec {
  readonly requiresEncoder: boolean;
  readonly cacheable: boolean;
  readonly construct: (input: unknown) => unknown;
  readonly encode: (constructed: unknown) => unknown;
  readonly failure: (
    step: "KeyEncoderFailed" | "EncodingFailed" | "InvalidKeyValue",
    cause: unknown
  ) => Error;
}

export type OperationPath = EffectArray.NonEmptyReadonlyArray<string>;

export interface OperationIdentity {
  readonly id: string;
  readonly path: OperationPath;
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
  readonly input: InputCodec | undefined;
  readonly metadata?: MetadataOperation;
}

export interface MutationOperation extends BufferedOperation {
  readonly kind: "Mutation";
  readonly input?: undefined;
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
  readonly input: InputCodec | undefined;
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
