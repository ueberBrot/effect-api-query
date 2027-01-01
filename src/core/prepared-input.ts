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
  readonly owner: InputOwner;
  readonly input: unknown;
  readonly slot: JsonValue;
}

const values = new WeakMap<object, ResolvedInput>();
const owners = new WeakMap<() => QueryKey, InputOwner>();

export const registerInputOwner = (
  key: () => QueryKey,
  codec: InputCodec | undefined,
  encoder: RuntimeKeyEncoder | undefined
): InputOwner | undefined => {
  if (codec === undefined) {
    return undefined;
  }

  const registered = owners.get(key);

  if (registered !== undefined) {
    return registered;
  }

  const owner = { codec, encoder };
  owners.set(key, owner);

  return owner;
};

const registerPreparedInput = <Input>(
  value: ResolvedInput
): PreparedInput<Input> => {
  const token = Object.freeze({
    "~effect-api-query/PreparedInput": Object.freeze({}),
  });

  values.set(token, value);

  return token;
};

const lookupInput = (value: ResolvedInput["input"]) => {
  if (value === skipToken) {
    throw new TypeError("skipToken is only supported by query options");
  }

  return Predicate.isObject(value) ? values.get(value) : undefined;
};

export const assertRawInput = (
  value: ResolvedInput["input"],
  message: string
) => {
  if (lookupInput(value) !== undefined) {
    throw new TypeError(message);
  }
};

export const readPreparedInput = (
  owner: InputOwner | undefined,
  value: ResolvedInput["input"]
) => {
  const prepared = lookupInput(value);

  if (prepared !== undefined && prepared.owner !== owner) {
    throw new TypeError("Prepared input belongs to another utility leaf");
  }

  return prepared;
};

const prepareValue = (
  owner: InputOwner,
  value: ResolvedInput["input"]
): ResolvedInput => {
  const { codec, encoder } = owner;
  const input = codec.construct(value);

  let step: Parameters<InputCodec["failure"]>[0] =
    encoder === undefined ? "EncodingFailed" : "KeyEncoderFailed";

  try {
    const encoded = (encoder ?? codec.encode)(input);
    step = "InvalidKeyValue";

    const slot =
      encoder === undefined
        ? canonicalizeOmittingUndefined(encoded)
        : canonicalize(encoded);

    return { owner, input, slot };
  } catch (error) {
    throw codec.failure(step, error);
  }
};

/** Resolves a value or this leaf's prepared token to its input and key slot. */
export const resolveInput = (
  owner: InputOwner | undefined,
  value: ResolvedInput["input"]
): ResolvedInput | undefined => {
  const prepared = readPreparedInput(owner, value);

  return owner === undefined
    ? undefined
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

  assertRawInput(
    input,
    "prepareInput requires a raw input, not a prepared token"
  );

  return registerPreparedInput(prepareValue(owner, input));
};
