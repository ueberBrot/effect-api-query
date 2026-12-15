import type { QueryKey } from "@tanstack/query-core";
import * as Predicate from "effect/Predicate";

import type { QueryView, SupportedQueryView } from "./inference";
import type { JsonValue } from "./types";

const keyVersion = "effect-api-query:v2:";

export type RpcKeyNamespace = readonly ["rpc"];

export type HttpKeyNamespace<Identifier extends string> = readonly [
  "http",
  Identifier,
];

export const rpcKeyNamespace: RpcKeyNamespace = Object.freeze(["rpc"] as const);

export const httpKeyNamespace = <Identifier extends string>(
  identifier: Identifier
): HttpKeyNamespace<Identifier> => Object.freeze(["http", identifier] as const);

const trailingSlots = new Map<unknown, number>(
  Object.entries({
    query: 1,
    metadata: 1,
    infinite: 1,
    live: 2,
    streamed: 2,
  } satisfies Record<QueryView, number>)
);

export type UtilityRootKey<
  Prefix extends readonly JsonValue[],
  Namespace extends readonly string[],
> = readonly [
  Prefix extends readonly []
    ? `${typeof keyVersion}[]`
    : `${typeof keyVersion}${string}`,
  ...Namespace,
];

export const utilityRootKey = (
  prefix: readonly JsonValue[],
  namespace: readonly string[]
): readonly [`${typeof keyVersion}${string}`, ...string[]] =>
  Object.freeze([`${keyVersion}${JSON.stringify(prefix)}`, ...namespace]);

export const branchKey = (
  root: readonly JsonValue[],
  segments: readonly string[]
): readonly JsonValue[] => Object.freeze([...root, ...segments]);

export type UtilityOperationKey<
  Root extends readonly JsonValue[],
  Path extends readonly string[],
> = readonly [...Root, ...Path, null];

export const utilityOperationKey = <
  Root extends readonly JsonValue[],
  Path extends readonly string[],
>(
  root: Root,
  path: Path
): UtilityOperationKey<Root, Path> =>
  Object.freeze([...root, ...path, null] as const);

export const viewKey = <
  const Key extends QueryKey,
  const View extends QueryView | "mutation",
>(
  operationKey: Key,
  view: View
): readonly [...Key, View] => Object.freeze([...operationKey, view]);

/** Selects every input and stream policy for one leaf's query view. */
export const viewPrefix = <
  const Key extends QueryKey,
  Leaf extends { readonly key: () => Key },
  View extends SupportedQueryView<Leaf>,
>(
  leaf: Leaf & { readonly key: () => Key },
  view: View
): readonly [...Key, View] => viewKey(leaf.key(), view);

export const entryKey = <const View extends QueryKey>(
  view: View,
  input: readonly [] | readonly [JsonValue],
  policy: readonly JsonValue[]
): View | readonly [...View, ...JsonValue[]] => {
  const slots: readonly JsonValue[] = [...input, ...policy];

  if (slots.length === 0) {
    return view;
  }

  const key: readonly [...View, ...JsonValue[]] = [...view, ...slots];

  return Object.freeze(key);
};

export const entrySlotIndexes = (view: QueryKey, inputless: boolean) => ({
  input: view.length,
  policy: inputless ? view.length : view.length + 1,
});

const shortestViewKey = (namespace: readonly string[]) =>
  viewKey(
    utilityOperationKey(utilityRootKey([], namespace), ["leaf"]),
    "query"
  );

const shortestViewKeyLengths = new Map<unknown, number>([
  [rpcKeyNamespace[0], shortestViewKey(rpcKeyNamespace).length],
  ["http", shortestViewKey(httpKeyNamespace("api")).length],
]);

export const generatedViewKeyLimit = (prefix: QueryKey): number => {
  const [namespace, adapter] = prefix;
  const shortestLength = shortestViewKeyLengths.get(adapter);
  const slots = trailingSlots.get(prefix.at(-1));

  if (
    !Predicate.isString(namespace) ||
    !namespace.startsWith(keyVersion) ||
    shortestLength === undefined ||
    slots === undefined ||
    prefix.length < shortestLength ||
    prefix.at(-2) !== null ||
    !prefix.slice(0, -2).every(Predicate.isString)
  ) {
    return Number.POSITIVE_INFINITY;
  }

  return prefix.length + slots;
};
