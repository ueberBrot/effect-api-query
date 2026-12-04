import { Effect, Predicate, SchemaAST, Stream } from "effect";
import type { RpcGroup } from "effect/rpc";
import { Rpc, RpcSchema } from "effect/rpc";

import { isCallback } from "../core/configure";
import type {
  OperationDescription,
  OperationInput,
  TreeErrors,
} from "../core/operation";
import type { ClientSource } from "../core/owned-client";
import { createSchemaKeyEncoding } from "../core/schema-key";
import {
  EffectRpcQueryConfigError,
  EffectRpcQueryError,
  EffectRpcQueryKeyError,
} from "./errors";
import { createStreamPreparation } from "./streamed-query";

type RpcRequest = Pick<
  Rpc.AnyWithProps,
  "_tag" | "payloadSchema" | "successSchema"
>;

type RpcInvoker<Result> = (
  // oxlint-disable-next-line anti-slop/no-unknown-parameters
  input: unknown,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters
  options: unknown
) => Result;

const rpcInputs = new WeakMap<RpcRequest, OperationInput>();

const compileRpcInput = (definition: RpcRequest): OperationInput => {
  const { payloadSchema, _tag: rpcTag } = definition;
  if (SchemaAST.isVoid(payloadSchema.ast)) {
    return { _tag: "Inputless" };
  }
  const keyEncoding = createSchemaKeyEncoding(payloadSchema);

  return {
    _tag: "Input",
    requiresEncoder: keyEncoding.requiresEncoder,
    cacheable: keyEncoding.cacheable,
    pageInput: (input) => payloadSchema.make(input),
    invalidKey: (cause) =>
      new EffectRpcQueryKeyError(
        "InvalidKeyValue",
        rpcTag,
        `The key payload for RPC ${rpcTag} is not JSON-safe`,
        cause
      ),
    prepare: (input, encoder) => {
      let normalized: unknown;
      try {
        normalized = payloadSchema.make(input);
      } catch (error) {
        throw new EffectRpcQueryKeyError(
          "PayloadConstructionFailed",
          rpcTag,
          `Could not construct the payload for RPC ${rpcTag}`,
          error
        );
      }
      let keyValue: unknown;
      try {
        keyValue = encoder
          ? encoder(normalized)
          : keyEncoding.encode(normalized);
      } catch (error) {
        throw new EffectRpcQueryKeyError(
          encoder ? "KeyEncoderFailed" : "PayloadEncodingFailed",
          rpcTag,
          `Could not encode the key payload for RPC ${rpcTag}`,
          error
        );
      }
      return { input: normalized, keyValue };
    },
  };
};

const createRpcInput = (definition: RpcRequest): OperationInput => {
  let input = rpcInputs.get(definition);
  if (input === undefined) {
    input = compileRpcInput(definition);
    if (input._tag === "Inputless" || input.cacheable) {
      rpcInputs.set(definition, input);
    }
  }
  return input;
};

// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type
const takeRpcOptions = (options: Record<string, unknown>) => {
  const { rpcOptions } = options;
  delete options["rpcOptions"];
  return rpcOptions;
};

const createRpcInvoker = <Result>(
  rpcTag: string,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters
  client: unknown,
  isResult: Predicate.Refinement<unknown, Result>
): RpcInvoker<Result> => {
  // oxlint-disable-next-line anti-slop/no-unknown-parameters
  const checked = (result: unknown): Result => {
    if (!isResult(result)) {
      throw new TypeError(
        `RPC client returned an unexpected value for tag ${rpcTag}`
      );
    }
    return result;
  };
  if (isCallback(client)) {
    return (input, options) => checked(client(rpcTag, input, options));
  }
  if (!Predicate.isObject(client)) {
    throw new EffectRpcQueryConfigError(
      "InvalidRpcClient",
      "RPC client must be a ready tag-keyed or flat RpcClient",
      { rpcTag }
    );
  }
  const candidate = client[rpcTag];
  if (
    !isCallback(candidate) ||
    (!Object.hasOwn(client, rpcTag) &&
      candidate ===
        Object.getOwnPropertyDescriptor(Object.prototype, rpcTag)?.value)
  ) {
    throw new EffectRpcQueryConfigError(
      "InvalidRpcClient",
      `RPC client is missing a function for tag ${rpcTag}`,
      { rpcTag }
    );
  }
  return (input, options) => checked(candidate.call(client, input, options));
};

const sourceInvoker = <Result>(
  rpcTag: string,
  source: ClientSource,
  isResult: Predicate.Refinement<unknown, Result>,
  provide: (
    acquire: Extract<ClientSource, { readonly _tag: "Owned" }>["acquire"],
    // oxlint-disable-next-line anti-slop/no-unknown-parameters
    invoke: (client: unknown) => RpcInvoker<Result>
  ) => RpcInvoker<Result>
): RpcInvoker<Result> =>
  source._tag === "Ready"
    ? createRpcInvoker(rpcTag, source.client, isResult)
    : // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
      provide(source.acquire, (client) =>
        createRpcInvoker(rpcTag, client, isResult)
      );

const describeRpc = (
  definition: RpcRequest,
  source: ClientSource
): OperationDescription => {
  const rpcTag = definition._tag;
  const identity = {
    id: rpcTag,
    path: rpcTag.split("."),
    input: createRpcInput(definition),
    unsupportedQueryHash: (option: "queryKeyHashFn" | "queryHash") =>
      new EffectRpcQueryConfigError(
        "UnsupportedQueryHash",
        `${option} must be configured through QueryClient defaults`,
        { rpcTag }
      ),
    takeOptions: takeRpcOptions,
  };
  if (!RpcSchema.isStreamSchema(definition.successSchema)) {
    const invoke = sourceInvoker(
      rpcTag,
      source,
      Effect.isEffect,
      // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
      (acquire, make) => (input, options) =>
        // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
        acquire.pipe(
          Effect.flatMap(({ client, context }) =>
            // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
            make(client)(input, options).pipe(Effect.provideContext(context))
          )
        )
    );
    return {
      ...identity,
      kind: "Unary",
      // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
      invoke: (input, options) => invoke(input, options),
      executionError: (operation, cause) =>
        new EffectRpcQueryError(rpcTag, operation, cause),
    };
  }
  const invoke = sourceInvoker(
    rpcTag,
    source,
    Stream.isStream,
    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
    (acquire, make) => (input, options) =>
      Stream.unwrap(
        // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context
        acquire.pipe(
          Effect.map(({ client, context }) =>
            make(client)(input, options).pipe(Stream.provideContext(context))
          )
        )
      )
  );
  return {
    ...identity,
    kind: "Streaming",
    prepareStream: createStreamPreparation({
      tag: rpcTag,
      invoke: (input, options) => invoke(input, options),
    }),
  };
};

export const isRpcGroup = (
  group: RpcGroup.Any
): group is RpcGroup.RpcGroup<Rpc.Any> =>
  Predicate.hasProperty(group, "requests") && Predicate.isMap(group.requests);

export const extractRpcs = (
  group: RpcGroup.Any,
  source: ClientSource
): readonly OperationDescription[] => {
  if (!isRpcGroup(group)) {
    throw new TypeError("Expected an Effect RPC group with a request map");
  }
  if (
    source._tag === "Ready" &&
    !Predicate.isFunction(source.client) &&
    !Predicate.isObject(source.client)
  ) {
    throw new EffectRpcQueryConfigError(
      "InvalidRpcClient",
      "RPC client must be a ready tag-keyed or flat RpcClient"
    );
  }
  return Array.from(group.requests.values(), (value) => {
    if (!Rpc.isRpc(value)) {
      throw new TypeError("Expected an Effect RPC declaration");
    }
    return describeRpc(value, source);
  });
};

export const rpcTreeErrors: TreeErrors = {
  invalidPrefix: (reason, cause) =>
    new EffectRpcQueryConfigError(
      "InvalidKeyPrefix",
      reason === "Shape"
        ? "keyPrefix must be a non-empty readonly tuple of JSON-safe values"
        : "keyPrefix must contain only JSON-safe values",
      { cause }
    ),
  invalidPath: (rpcTag) =>
    new EffectRpcQueryConfigError(
      "InvalidRpcPath",
      `RPC tag ${rpcTag} cannot be projected into a utility path`,
      { rpcTag }
    ),
  pathCollision: (rpcTag, segments, relation) => {
    const path = segments.join(".");
    return new EffectRpcQueryConfigError(
      "RpcPathCollision",
      `RPC tag ${rpcTag} ${relation} utility path ${path}`,
      { path, rpcTag }
    );
  },
  unknownEncoder: (rpcTag) =>
    new EffectRpcQueryConfigError(
      "UnknownKeyEncoder",
      `No payload-bearing RPC exists for key encoder ${rpcTag}`,
      { rpcTag }
    ),
  missingEncoder: (rpcTag) =>
    new EffectRpcQueryConfigError(
      "MissingKeyEncoder",
      `RPC ${rpcTag} requires a safe custom key encoder`,
      { rpcTag }
    ),
};
