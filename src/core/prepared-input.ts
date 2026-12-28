import { skipToken } from "@tanstack/query-core";
import type { QueryKey } from "@tanstack/query-core";
import * as Predicate from "effect/Predicate";

import { canonicalize, canonicalizeOmittingUndefined } from "./canonical-key";
import type { InferInput, SupportedQueryView } from "./inference";
import type { InputCodec, RuntimeKeyEncoder } from "./operation";
import type { JsonValue } from "./types";

/** Opaque, owner-bound preparation. Retained execution input must remain unchanged. */
export interface PreparedInput<Input> {
  readonly "~effect-api-query/PreparedInput": { readonly input?: Input };
}

/** One input-bearing leaf. Inputless leaves have no owner. */
export interface InputOwner {
  readonly codec: InputCodec;
  readonly encoder: RuntimeKeyEncoder | undefined;
}

export interface ResolvedInput {
  readonly input: unknown;
  readonly slot: readonly [] | readonly [JsonValue];
}

interface PreparedValue extends ResolvedInput {
  readonly owner: InputOwner;
  readonly slot: readonly [JsonValue];
}

const values = new WeakMap<object, PreparedValue>();
const owners = new WeakMap<() => QueryKey, InputOwner>();

export const registerInputOwner = (key: () => QueryKey, owner: InputOwner) => {
  owners.set(key, owner);
};

const registerPreparedInput = <Input>(
  value: PreparedValue
): PreparedInput<Input> => {
  const token = Object.freeze({
    "~effect-api-query/PreparedInput": Object.freeze({}),
  });

  values.set(token, value);

  return token;
};

export const isPreparedInput = (
  value: ResolvedInput["input"]
): value is PreparedInput<unknown> =>
  Predicate.isObject(value) && values.has(value);

export const readPreparedInput = (
  owner: InputOwner | undefined,
  value: ResolvedInput["input"]
) => {
  const prepared = Predicate.isObject(value) ? values.get(value) : undefined;

  if (prepared !== undefined && prepared.owner !== owner) {
    throw new TypeError("Prepared input belongs to another utility leaf");
  }

  return prepared;
};

const prepareValue = (
  owner: InputOwner,
  value: ResolvedInput["input"]
): PreparedValue => {
  if (value === skipToken) {
    throw new TypeError("skipToken is only supported by query options");
  }

  const { codec, encoder } = owner;
  const input = codec.construct(value);

  let step: Parameters<InputCodec["failure"]>[0] =
    encoder === undefined ? "EncodingFailed" : "KeyEncoderFailed";

  try {
    const encoded = (encoder ?? codec.encode)(input);
    step = "InvalidKeyValue";

    const keyValue =
      encoder === undefined
        ? canonicalizeOmittingUndefined(encoded)
        : canonicalize(encoded);

    return { owner, input, slot: [keyValue] };
  } catch (error) {
    throw codec.failure(step, error);
  }
};

/** Resolves a value or this leaf's prepared token to its input and key slot. */
export const resolveInput = (
  owner: InputOwner | undefined,
  value: ResolvedInput["input"]
): ResolvedInput => {
  const prepared = readPreparedInput(owner, value);

  return owner === undefined
    ? { input: undefined, slot: [] }
    : (prepared ?? prepareValue(owner, value));
};

/** Constructs and encodes once for repeated keys/options on this utility leaf. */
export const prepareInput = <Leaf extends { readonly key: () => QueryKey }>(
  leaf: Leaf & ([SupportedQueryView<Leaf>] extends [never] ? never : unknown),
  input: InferInput<NoInfer<Leaf>>
): PreparedInput<InferInput<Leaf>> => {
  const owner = owners.get(leaf.key);

  if (owner === undefined) {
    throw new TypeError(
      "Prepared inputs require a generated input-bearing query leaf"
    );
  }

  return registerPreparedInput(prepareValue(owner, input));
};
