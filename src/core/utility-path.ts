import { canonicalizeArray } from "./canonical-key";
import type { OperationPath, TreeErrors } from "./operation";
import type { JsonValue } from "./types";

export interface KeyPrefixInput {
  readonly keyPrefix?: unknown;
}

export const normalizeUtilityKeyPrefix = (
  options: KeyPrefixInput | undefined,
  invalid: TreeErrors["invalidPrefix"]
): readonly JsonValue[] => {
  if (options === undefined || !("keyPrefix" in options)) {
    return [];
  }

  const { keyPrefix } = options;

  if (!Array.isArray(keyPrefix) || keyPrefix.length === 0) {
    throw invalid(
      "keyPrefix must be a non-empty readonly tuple of JSON-safe values"
    );
  }

  try {
    return canonicalizeArray(keyPrefix);
  } catch (error) {
    throw invalid("keyPrefix must contain only JSON-safe values", error);
  }
};

const reservedSegments = new Set([
  "__proto__",
  "call",
  "constructor",
  "effect",
  "infiniteKey",
  "infiniteOptions",
  "key",
  "liveKey",
  "liveOptions",
  "metadataKey",
  "metadataOptions",
  "mutationKey",
  "mutationOptions",
  "prototype",
  "queryFilter",
  "queryKey",
  "queryOptions",
  "streamedKey",
  "streamedOptions",
  "toStream",
]);

export type InvalidUtilityPath =
  | "invalid"
  | "duplicate"
  | "parent"
  | "descendant";

interface PathTrieNode {
  readonly children: Map<string, PathTrieNode>;
  readonly firstPath: OperationPath;
}

const createTrieNode = (firstPath: OperationPath): PathTrieNode => ({
  children: new Map(),
  firstPath,
});

export const validateUtilityPaths = <
  Operation extends { readonly path: OperationPath },
>(
  operations: readonly Operation[],
  error: (
    operation: Operation,
    kind: InvalidUtilityPath,
    conflictingPath: OperationPath
  ) => Error
): void => {
  const root = new Map<string, PathTrieNode>();

  for (const operation of operations) {
    const { path } = operation;

    if (path.some((segment) => !segment || reservedSegments.has(segment))) {
      throw error(operation, "invalid", path);
    }

    let level = root;

    for (const [index, segment] of path.entries()) {
      let node = level.get(segment);

      if (node === undefined) {
        node = createTrieNode(path);
        level.set(segment, node);
      } else if (index === path.length - 1) {
        throw error(
          operation,
          node.children.size === 0 ? "duplicate" : "descendant",
          node.firstPath
        );
      } else if (node.children.size === 0) {
        throw error(operation, "parent", node.firstPath);
      }

      level = node.children;
    }
  }
};
