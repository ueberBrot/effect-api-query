import { hashKey } from "@tanstack/query-core";
import type { QueryKey } from "@tanstack/query-core";
import * as Schema from "effect/Schema";

import { canonicalize, canonicalizeArray } from "./canonical-key";
import type {
  BoundDescriptorInput,
  InferInput,
  SupportedQueryView,
} from "./inference";
import { viewPrefix } from "./key-layout";
import { descriptorInput, isPreparedInput } from "./prepared-input";
import type { PreparedInput } from "./prepared-input";
import type { JsonValue } from "./types";

declare const descriptorType: unique symbol;

/** A JSON selection. Contract revisions are application-owned compatibility identifiers. */
export interface QueryDescriptor<
  Leaf,
  View extends Exclude<SupportedQueryView<Leaf>, "infinite">,
> {
  readonly [descriptorType]?: { readonly leaf: Leaf };
  readonly version: 1;
  readonly contract: string;
  readonly operation: readonly JsonValue[];
  readonly view: View;
  readonly input: JsonValue;
  readonly identity: JsonValue;
}

export class QueryDescriptorError extends Error {
  readonly _tag = "QueryDescriptorError";
  readonly code: "Malformed" | "Incompatible" | "Input" | "Identity";
  constructor(code: QueryDescriptorError["code"]) {
    super(`Query descriptor rejected: ${code}`);
    this.name = "QueryDescriptorError";
    this.code = code;
  }
}

const envelope =
  /* @__PURE__ */
  (() =>
    Schema.Struct({
      version: Schema.Literal(1),
      contract: Schema.String,
      operation: Schema.Array(Schema.Json),
      view: Schema.String,
      input: Schema.Json,
      identity: Schema.Json,
    }))();

const isBoundDescriptorInput = <
  Leaf extends { readonly key: () => QueryKey },
  View extends Exclude<SupportedQueryView<Leaf>, "infinite">,
>(
  value: PreparedInput<InferInput<Leaf>> | InferInput<Leaf> | undefined
): value is BoundDescriptorInput<Leaf, View> =>
  value === undefined || isPreparedInput(value);

const rejectAs = <A>(code: QueryDescriptorError["code"], run: () => A): A => {
  try {
    return run();
  } catch {
    throw new QueryDescriptorError(code);
  }
};

/** Binds one explicit operation/view to each receiving ready-client owner. */
export const createQueryDescriptor = <
  Leaf extends { readonly key: () => QueryKey },
  View extends Exclude<SupportedQueryView<Leaf>, "infinite">,
  Encoded,
>(
  leaf: Leaf,
  view: View,
  options: {
    readonly contract: string;
    readonly input: Schema.Codec<InferInput<NoInfer<Leaf>>, Encoded>;
  }
) => {
  const operation = canonicalizeArray(leaf.key());
  const { contract } = options;
  const prefix = viewPrefix(leaf, view);

  if (
    !["query", "metadata", "streamed", "live"].includes(view) ||
    !(`${view}Options` in leaf) ||
    !(`${view}Key` in leaf)
  ) {
    throw new QueryDescriptorError("Incompatible");
  }

  const encode = Schema.encodeUnknownSync(options.input);
  const decode = Schema.decodeUnknownSync(options.input);

  const restore = (encoded: JsonValue) =>
    rejectAs("Input", () => descriptorInput(leaf.key, decode(encoded)));

  return Object.freeze({
    capture: (input: InferInput<Leaf>): QueryDescriptor<Leaf, View> => {
      const { identity } = rejectAs("Input", () =>
        descriptorInput(leaf.key, input)
      );

      const encoded = rejectAs("Input", () => canonicalize(encode(input)));

      if (hashKey([identity]) !== hashKey([restore(encoded).identity])) {
        throw new QueryDescriptorError("Identity");
      }

      return Object.freeze({
        version: 1,
        contract,
        operation,
        view,
        input: encoded,
        identity,
      });
    },
    // oxlint-disable-next-line anti-slop/no-unknown-parameters
    bind: (value: unknown) => {
      const descriptor = rejectAs("Malformed", () =>
        Schema.decodeUnknownSync(envelope, { onExcessProperty: "error" })(
          canonicalize(value)
        )
      );

      if (
        descriptor.contract !== contract ||
        descriptor.view !== view ||
        hashKey(descriptor.operation) !== hashKey(operation)
      ) {
        throw new QueryDescriptorError("Incompatible");
      }

      const prepared = restore(descriptor.input);

      if (hashKey([prepared.identity]) !== hashKey([descriptor.identity])) {
        throw new QueryDescriptorError("Identity");
      }

      const boundInput = prepared.token?.();

      if (!isBoundDescriptorInput<Leaf, View>(boundInput)) {
        throw new QueryDescriptorError("Input");
      }

      return Object.freeze({
        leaf,
        view,
        prefix,
        input: boundInput,
      });
    },
  });
};
