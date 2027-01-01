import type {
  GetNextPageParamFunction,
  Query,
  QueryFunctionContext,
  QueryPersister,
} from "@tanstack/query-core";
import * as Function from "effect/Function";
import * as Iterable from "effect/Iterable";
import * as Predicate from "effect/Predicate";

import { isCallback } from "./configure";
import type { RuntimeOptions } from "./configure";
import type { Container } from "./container-sharing";
import { findQuery } from "./query-entry";

export interface FetchedPolicy {
  readonly policy: unknown;
  readonly signal: AbortSignal;
  readonly finish: (<Data>(data: Data) => Data) | undefined;
}

interface Responses {
  readonly request: Promise<unknown>;
  readonly records: WeakMap<object, FetchedPolicy>;
}

const queriesByOptions = new WeakMap<object, WeakRef<Query>>();

const fetchedPolicies = new WeakMap<Promise<unknown>, Responses>();

const pendingAttempts = new WeakSet<AbortSignal>();

const insideCallback = new WeakSet<Promise<unknown>>();

const availableFetch = (options: RuntimeOptions): Responses | undefined => {
  const query = queriesByOptions.get(options)?.deref();

  if (query?.promise === undefined || insideCallback.has(query.promise)) {
    return undefined;
  }

  return query.state.fetchStatus === "fetching"
    ? fetchedPolicies.get(query.promise)
    : undefined;
};

const guardCursor = (
  next: GetNextPageParamFunction<unknown>
): GetNextPageParamFunction<unknown> =>
  function cursor(this: RuntimeOptions, ...args) {
    const active = availableFetch(this);

    if (active === undefined) {
      return next.apply(this, args);
    }

    insideCallback.add(active.request);

    try {
      return next.apply(this, args);
    } finally {
      insideCallback.delete(active.request);
    }
  };

const guardPersister = (persist: QueryPersister): QueryPersister =>
  function persistResult(this: RuntimeOptions, execute, context, query) {
    const active = query.promise;
    const result = persist.call(this, execute, context, query);

    if (active !== undefined && Predicate.isPromise(result)) {
      insideCallback.add(active);
      const finish = () => insideCallback.delete(active);
      void result.then(finish).catch(finish);
    }

    return result;
  };

export const protectWrites = (options: RuntimeOptions) => {
  const { getNextPageParam, persister } = options;

  return {
    ...(isCallback(getNextPageParam) && {
      getNextPageParam: guardCursor(getNextPageParam),
    }),
    ...(isCallback(persister) && { persister: guardPersister(persister) }),
  };
};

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
      const responses = fetchedPolicies.get(query.promise) ?? {
        request: query.promise,
        records: new WeakMap<object, FetchedPolicy>(),
      };

      responses.records.set(data, {
        policy: structuralSharing,
        finish,
        signal,
      });
      fetchedPolicies.set(query.promise, responses);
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
  const active = availableFetch(options);

  if (active === undefined) {
    return undefined;
  }

  const { records, request } = active;
  const policy = records.get(data) ?? pagePolicy(records, data);

  if (policy === undefined || pendingAttempts.has(policy.signal)) {
    return undefined;
  }

  fetchedPolicies.delete(request);

  return policy;
};
