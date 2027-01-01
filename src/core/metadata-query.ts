import type { QueryFunctionContext } from "@tanstack/query-core";
import * as Predicate from "effect/Predicate";

import type { RuntimeOptions } from "./configure";
import { markFetched } from "./decoded-sharing";

const fields = ["data", "status", "headers"] as const;

const isEnumerableDataProperty = (descriptor: PropertyDescriptor) =>
  descriptor.enumerable === true && Object.hasOwn(descriptor, "value");

const hasPlainSnapshotProperties = (value: RuntimeOptions) =>
  Object.isFrozen(value) &&
  Object.values(Object.getOwnPropertyDescriptors(value)).every(
    isEnumerableDataProperty
  );

const headersToCopy = (headers: RuntimeOptions[string]) =>
  Predicate.isObject(headers) &&
  (Object.getPrototypeOf(headers) !== Object.prototype ||
    !hasPlainSnapshotProperties(headers))
    ? headers
    : undefined;

const ownEnvelope = <Data extends RuntimeOptions>(data: Data) => {
  const copy = { ...data };
  const envelope: RuntimeOptions = copy;

  for (const name of fields) {
    if (!Object.hasOwn(copy, name) && name in data) {
      envelope[name] = data[name];
    }
  }

  const headers = headersToCopy(envelope["headers"]);

  if (headers !== undefined) {
    envelope["headers"] = Object.freeze({ ...headers });
  }

  return Object.freeze(copy);
};

export const freezeMetadata = <Data>(data: Data): Data => {
  if (!Predicate.isObject(data)) {
    return data;
  }

  if (
    hasPlainSnapshotProperties(data) &&
    fields.every((name) => Object.hasOwn(data, name)) &&
    headersToCopy(data["headers"]) === undefined
  ) {
    return data;
  }

  return ownEnvelope(data);
};

export const markFetchedMetadata = (
  context: QueryFunctionContext,
  data: unknown
) => markFetched(context, freezeMetadata(data), freezeMetadata);
