import type { QueryFunctionContext } from "@tanstack/query-core";
import * as Predicate from "effect/Predicate";

import type { RuntimeOptions } from "./configure";
import type { ShareNode } from "./container-sharing";
import {
  applySharingPolicy,
  isFetched,
  markFetched,
  shareDecodedData,
  takeFetchedPolicy,
} from "./decoded-sharing";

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

const shareFetchedMetadata: ShareNode = (previous, data) => {
  if (!Predicate.isObject(previous) || !Predicate.isObject(data)) {
    return shareDecodedData(previous, data);
  }

  const { headers } = data;

  const previousEnvelope = hasPlainSnapshotProperties(
    Object.getOwnPropertyDescriptors(previous)
  )
    ? previous
    : Object.fromEntries(
        Object.keys(data)
          .filter((name) => Object.hasOwn(previous, name))
          .map((name) => [name, previous[name]])
      );

  const previousHeaderProperty = Object.getOwnPropertyDescriptor(
    previousEnvelope,
    "headers"
  );

  const previousHeaders: unknown = previousHeaderProperty?.value;

  const sameHeaders =
    isEnumerableDataProperty(previousHeaderProperty) &&
    Predicate.isObject(headers) &&
    Predicate.isObject(previousHeaders) &&
    Object.keys(headers).length ===
      Object.getOwnPropertyNames(previousHeaders).length &&
    Object.entries(headers).every(([name, value]) => {
      const property = Object.getOwnPropertyDescriptor(previousHeaders, name);

      return isEnumerableDataProperty(property) && property?.value === value;
    });

  const shared = shareDecodedData(previousEnvelope, {
    ...data,
    headers: previousHeaders,
  });

  return sameHeaders || !Predicate.isObject(shared)
    ? shared
    : { ...shared, headers };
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
    ? markFetched(context, freezeMetadata(ownEnvelope(data)))
    : data;

/** Freezes fetched results only. Data that the application writes stays its own. */
export const shareMetadataOptions = (
  options: RuntimeOptions
): RuntimeOptions => {
  const structuralSharing: ShareNode = (previous, data) => {
    const isFetchedResult = Predicate.isObject(data) && isFetched(data);
    const fetchedPolicy = takeFetchedPolicy(data);

    const policy = Object.hasOwn(options, "structuralSharing")
      ? options["structuralSharing"]
      : fetchedPolicy;

    return isFetchedResult
      ? freezeMetadata(
          applySharingPolicy(policy, previous, data, shareFetchedMetadata)
        )
      : applySharingPolicy(policy, previous, data);
  };

  return { ...options, structuralSharing };
};
