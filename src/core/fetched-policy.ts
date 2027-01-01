import type { Query, QueryFunctionContext } from "@tanstack/query-core";
import * as Function from "effect/Function";
import * as Iterable from "effect/Iterable";
import * as Predicate from "effect/Predicate";

import type { RuntimeOptions } from "./configure";
import type { Container } from "./container-sharing";
import { findQuery } from "./query-entry";

export interface FetchedPolicy {
  readonly policy: unknown;
  readonly signal: AbortSignal;
  readonly finish: (<Data>(data: Data) => Data) | undefined;
}

const queriesByOptions = new WeakMap<object, WeakRef<Query>>();

const fetchedPolicies = new WeakMap<
  Promise<unknown>,
  WeakMap<object, FetchedPolicy>
>();

const pendingAttempts = new WeakSet<AbortSignal>();

export const beginAttempt = (signal: AbortSignal) => {
  pendingAttempts.add(signal);
};

export const markFetched = <Data>(
  context: QueryFunctionContext,
  data: Data,
  finish?: FetchedPolicy["finish"]
): Data => {
  const { signal } = context;
  pendingAttempts.delete(signal);

  if (Predicate.isObjectOrArray(data) && !signal.aborted) {
    const { query, structuralSharing } = findQuery(context);

    if (query?.promise !== undefined) {
      const records =
        fetchedPolicies.get(query.promise) ??
        new WeakMap<object, FetchedPolicy>();

      records.set(data, { policy: structuralSharing, finish, signal });
      fetchedPolicies.set(query.promise, records);
      queriesByOptions.set(query.options, new WeakRef(query));
    }
  }

  return data;
};

/** Skips getters, because Query Core reads nothing when sharing is off. */
const ownSlot = (
  container: Container,
  key: PropertyKey
): { readonly value?: unknown } | undefined =>
  Object.getOwnPropertyDescriptor(container, key);

const pagePolicy = (
  records: WeakMap<object, FetchedPolicy>,
  data: Container
): FetchedPolicy | undefined => {
  const pages = ownSlot(data, "pages")?.value;

  if (!Array.isArray(pages)) {
    return undefined;
  }

  const values = Function.pipe(
    Array.prototype.keys.call(pages),
    Iterable.map((index) => ownSlot(pages, index)?.value),
    Iterable.filter(Predicate.isObjectOrArray)
  );

  for (const value of values) {
    const policy = records.get(value);

    if (policy !== undefined) {
      return policy;
    }
  }

  return undefined;
};

export const takeFetchedPolicy = (
  options: RuntimeOptions,
  data: Container
): FetchedPolicy | undefined => {
  const query = queriesByOptions.get(options)?.deref();

  if (query?.promise === undefined || query.state.fetchStatus === "idle") {
    return undefined;
  }

  const records = fetchedPolicies.get(query.promise);

  if (records === undefined) {
    return undefined;
  }

  const policy = records.get(data) ?? pagePolicy(records, data);

  if (policy === undefined || pendingAttempts.has(policy.signal)) {
    return undefined;
  }

  fetchedPolicies.delete(query.promise);

  return policy;
};
