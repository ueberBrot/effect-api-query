import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import type * as Rpc from "effect/rpc/Rpc";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcSchema from "effect/rpc/RpcSchema";
import * as SchemaAST from "effect/SchemaAST";
import * as Stream from "effect/Stream";

import { canonicalizeOmittingUndefined } from "../core/canonical-key";
import type { ClientSource } from "../core/client-source";
import { isCallback } from "../core/configure";
import type { RuntimeOptions } from "../core/configure";
import type {
  OperationDescription,
  OperationErrors,
  OperationInput,
  TreeErrors,
} from "../core/operation";
import { createSchemaKeyEncoding } from "../core/schema-key";
import { EffectRpcQueryConfigError } from "./config-error";
import { rpcContractOperations } from "./contract";
import type { RpcContractOperation } from "./contract";
import { EffectRpcQueryEmptyStreamError } from "./empty-stream-error";
import { EffectRpcQueryError } from "./errors";
import { EffectRpcQueryKeyError } from "./key-error";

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

  // oxlint-disable-next-line anti-slop/no-unknown-parameters
  const construct = (input: unknown) => {
    try {
      return payloadSchema.make(input);
    } catch (error) {
      throw new EffectRpcQueryKeyError(
        "PayloadConstructionFailed",
        rpcTag,
        `Could not construct the payload for RPC ${rpcTag}`,
        error
      );
    }
  };

  const invalidKey = (cause: unknown) =>
    new EffectRpcQueryKeyError(
      "InvalidKeyValue",
      rpcTag,
      `The key payload for RPC ${rpcTag} is not JSON-safe`,
      cause
    );

  return {
    _tag: "Input",
    requiresEncoder: keyEncoding.requiresEncoder,
    cacheable: keyEncoding.cacheable,
    pageInput: construct,
    invalidKey,
    prepare: (input, encoder) => {
      const normalized = construct(input);
      let encoded: unknown;

      try {
        encoded = encoder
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

      if (encoder) {
        return { input: normalized, keyValue: encoded };
      }

      try {
        return {
          input: normalized,
          keyValue: canonicalizeOmittingUndefined(encoded),
          canonical: true,
        };
      } catch (error) {
        throw invalidKey(error);
      }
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

const takeRpcOptions = (options: RuntimeOptions) => {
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

const rpcOperationErrors = (rpcTag: string): OperationErrors => ({
  config: (code, message) =>
    new EffectRpcQueryConfigError(code, message, { rpcTag }),
  execution: (operation, cause) =>
    new EffectRpcQueryError(rpcTag, operation, cause),
  emptyStream: () => new EffectRpcQueryEmptyStreamError(rpcTag),
});

const describeRpc = (
  { tag: rpcTag, path, rpc: definition }: RpcContractOperation,
  source: ClientSource<unknown>
): OperationDescription => {
  const identity = {
    id: rpcTag,
    path,
    input: createRpcInput(definition),
    errors: rpcOperationErrors(rpcTag),
    takeOptions: takeRpcOptions,
  };

  if (!RpcSchema.isStreamSchema(definition.successSchema)) {
    return {
      ...identity,
      kind: "Unary",
      invoke: source.bindEffect((client) =>
        createRpcInvoker(rpcTag, client, Effect.isEffect)
      ),
    };
  }

  const stream = {
    open: source.bindStream((client) =>
      createRpcInvoker(rpcTag, client, Stream.isStream)
    ),
  };

  return {
    ...identity,
    kind: "Streaming",
    stream: () => stream,
  };
};

// oxlint-disable-next-line anti-slop/no-unknown-parameters
export const checkRpcClient = (client: unknown) => {
  if (!Predicate.isFunction(client) && !Predicate.isObject(client)) {
    throw new EffectRpcQueryConfigError(
      "InvalidRpcClient",
      "RPC client must be a ready tag-keyed or flat RpcClient"
    );
  }
};

export const extractRpcs = (
  group: RpcGroup.RpcGroup<Rpc.Any>,
  source: ClientSource<unknown>
): readonly OperationDescription[] =>
  rpcContractOperations(group).map((operation) =>
    describeRpc(operation, source)
  );

export const rpcTreeErrors: TreeErrors = {
  invalidPrefix: (message, cause) =>
    new EffectRpcQueryConfigError("InvalidKeyPrefix", message, { cause }),
  invalidPath: ({ id: rpcTag }) =>
    new EffectRpcQueryConfigError(
      "InvalidRpcPath",
      `RPC tag ${rpcTag} cannot be projected into a utility path`,
      { rpcTag }
    ),
  pathCollision: ({ id: rpcTag }, segments, relation) => {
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
  missingEncoder: ({ id: rpcTag }) =>
    new EffectRpcQueryConfigError(
      "MissingKeyEncoder",
      `RPC ${rpcTag} requires a safe custom key encoder`,
      { rpcTag }
    ),
};
