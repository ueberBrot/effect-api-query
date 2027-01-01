import type { QueryFunctionContext } from "@tanstack/query-core";
import * as Predicate from "effect/Predicate";

import type { RuntimeOptions } from "./configure";
import { markFetched } from "./decoded-sharing";

const isEnumerableDataProperty = (descriptor?: PropertyDescriptor) =>
  descriptor?.enumerable === true && Object.hasOwn(descriptor, "value");

const hasPlainSnapshotProperties = (descriptors: PropertyDescriptorMap) =>
  Object.values(descriptors).every(isEnumerableDataProperty);

export const freezeMetadata = <Data>(data: Data): Data => {
  if (!Predicate.isObject(data)) {
    return data;
  }

  const { headers } = data;

  const snapshot =
    Predicate.isObject(headers) &&
    (!Object.isFrozen(headers) ||
      Object.getPrototypeOf(headers) !== Object.prototype ||
      !hasPlainSnapshotProperties(Object.getOwnPropertyDescriptors(headers)))
      ? Object.freeze({ ...headers })
      : headers;

  return Object.isFrozen(data) &&
    snapshot === headers &&
    hasPlainSnapshotProperties(Object.getOwnPropertyDescriptors(data))
    ? data
    : Object.freeze({ ...data, headers: snapshot });
};

const ownEnvelope = (data: RuntimeOptions): RuntimeOptions => {
  const inherited = ["data", "status", "headers"].filter(
    (name) => !Object.hasOwn(data, name) && name in data
  );

  return inherited.length === 0
    ? data
    : {
        ...data,
        ...Object.fromEntries(inherited.map((name) => [name, data[name]])),
      };
};

export const markFetchedMetadata = (
  context: QueryFunctionContext,
  data: unknown
) =>
  Predicate.isObject(data)
    ? markFetched(context, freezeMetadata(ownEnvelope(data)), freezeMetadata)
    : data;
