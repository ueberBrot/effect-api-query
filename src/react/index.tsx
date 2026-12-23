"use client";

import type { DehydratedState, QueryClient } from "@tanstack/query-core";
import { HydrationBoundary, QueryClientProvider } from "@tanstack/react-query";
import * as Function from "effect/Function";
import * as Result from "effect/Result";
import * as React from "react";
import type { ReactElement, ReactNode } from "react";

import {
  decodedHydration,
  readSnapshotDecoding,
} from "../core/hydration-snapshot";
import type { DecodingRegistry } from "../core/hydration-snapshot";
import type { QueryOwner } from "../core/query-owner";

const missingProvider = Symbol("missingProvider");

const queryClientTokens = new WeakMap<QueryClient, number>();
let nextQueryClientToken = 1;

const getQueryClientKey = (client: QueryClient): number => {
  const existing = queryClientTokens.get(client);

  if (existing !== undefined) {
    return existing;
  }

  const token = nextQueryClientToken;
  nextQueryClientToken += 1;
  queryClientTokens.set(client, token);

  return token;
};

const provideKeyedQueryClient = (
  client: QueryClient | undefined,
  children: ReactNode
): ReactNode =>
  client === undefined ? (
    children
  ) : (
    <QueryClientProvider client={client} key={getQueryClientKey(client)}>
      {children}
    </QueryClientProvider>
  );

const QueryOwnerContext = React.createContext<
  QueryOwner<unknown> | typeof missingProvider
>(missingProvider);

QueryOwnerContext.displayName = "QueryOwnerContext";

/**
 * Props accepted by {@link QueryOwnerProvider}.
 */
export interface QueryOwnerProviderProps {
  /** The caller-owned query owner to expose to descendants. */
  readonly owner: QueryOwner<unknown>;
  /**
   * Whether to render a `QueryClient`-keyed `<QueryClientProvider>` for `owner.queryClient`.
   * Set to `false` when an outer host (such as TanStack Start) already provides the `QueryClient`.
   * @default true
   */
  readonly provideQueryClient?: boolean;
  /** Descendant elements that read the query owner or query cache. */
  readonly children?: ReactNode;
}

/**
 * Props accepted by the `Provider` returned by {@link createQueryUtilsContext}.
 * Accepts either a `QueryOwner<Utils>` or a plain `utils` value with an optional `QueryClient`.
 */
export type QueryUtilsProviderProps<Utils> =
  | {
      /** Caller-owned query owner whose `resources` and `queryClient` are provided to descendants. */
      readonly owner: QueryOwner<Utils>;
      /**
       * Whether to render a `QueryClient`-keyed `<QueryClientProvider>` for `owner.queryClient`.
       * Set to `false` when an outer host already provides the `QueryClient`.
       * @default true
       */
      readonly provideQueryClient?: boolean;
      /** Descendant elements that read the utility tree, query owner, or query cache. */
      readonly children?: ReactNode;
      readonly utils?: never;
      readonly client?: never;
    }
  | {
      /** Utility tree or application resource bundle provided to `useQueryUtils()`. */
      readonly utils: Utils;
      /** Optional `QueryClient` to provide via a keyed `<QueryClientProvider>`. */
      readonly client?: QueryClient;
      /** Descendant elements that read the utility tree or query cache. */
      readonly children?: ReactNode;
      readonly owner?: never;
      readonly provideQueryClient?: never;
    };

/**
 * Typed React context pair returned by {@link createQueryUtilsContext}.
 */
export interface QueryUtilsContext<Utils> {
  /** Provides the utility tree (and optional `QueryOwner` / keyed `QueryClientProvider`) to descendants. */
  readonly Provider: (props: QueryUtilsProviderProps<Utils>) => ReactElement;
  /** Reads the utility tree from the nearest matching `Provider`. */
  readonly useQueryUtils: () => Utils;
}

/**
 * Lifecycle-neutral provider that exposes a caller-owned `QueryOwner` via React context
 * and optionally renders a `QueryClient`-keyed `<QueryClientProvider>` so swapping owners
 * remounts downstream observers onto the replacement cache.
 */
export const QueryOwnerProvider = ({
  children,
  owner,
  provideQueryClient = true,
}: QueryOwnerProviderProps): ReactElement => (
  <QueryOwnerContext.Provider value={owner}>
    {provideKeyedQueryClient(
      provideQueryClient ? owner.queryClient : undefined,
      children
    )}
  </QueryOwnerContext.Provider>
);

/**
 * Reads the current `QueryOwner` from the nearest {@link QueryOwnerProvider}
 * or a query utils `Provider` given an `owner`.
 * @throws {Error} When called outside a `QueryOwnerProvider` or owner-backed utils `Provider`.
 */
export const useQueryOwner = (): QueryOwner<unknown> => {
  const owner = React.useContext(QueryOwnerContext);

  if (owner === missingProvider) {
    throw new Error(
      "useQueryOwner must be used within a QueryOwnerProvider or a query utils Provider given an owner."
    );
  }

  return owner;
};

/**
 * Creates a typed React context pair (`Provider` and `useQueryUtils`) for a generated utility tree
 * or application resource bundle without wrapping native `@tanstack/react-query` hooks.
 */
export const createQueryUtilsContext = <Utils,>(options?: {
  readonly displayName?: string;
}): QueryUtilsContext<Utils> => {
  const displayName = options?.displayName;

  const UtilsContext = React.createContext<Utils | typeof missingProvider>(
    missingProvider
  );

  if (displayName !== undefined) {
    UtilsContext.displayName = displayName;
  }

  const Provider = (props: QueryUtilsProviderProps<Utils>): ReactElement => {
    if (props.owner !== undefined) {
      return (
        <QueryOwnerProvider
          owner={props.owner}
          provideQueryClient={props.provideQueryClient ?? true}
        >
          <UtilsContext.Provider value={props.owner.resources}>
            {props.children}
          </UtilsContext.Provider>
        </QueryOwnerProvider>
      );
    }

    return (
      <UtilsContext.Provider value={props.utils}>
        {provideKeyedQueryClient(props.client, props.children)}
      </UtilsContext.Provider>
    );
  };

  if (displayName !== undefined) {
    Provider.displayName = `${displayName}.Provider`;
  }

  const useQueryUtils = (): Utils => {
    const value = React.useContext(UtilsContext);

    if (value === missingProvider) {
      const target =
        displayName === undefined ? "its Provider" : `${displayName}.Provider`;

      throw new Error(`useQueryUtils must be used within ${target}.`);
    }

    return value;
  };

  return {
    Provider,
    useQueryUtils,
  };
};

/**
 * Props accepted by {@link HydrateQueries}.
 */
export interface HydrateQueriesProps {
  /** The registry that encoded the snapshot, or one built from the same contract and `keyPrefix`. */
  readonly registry: DecodingRegistry;
  /** The result of `dehydrateQueries`. Pass the same object on each render. */
  readonly state: DehydratedState | null | undefined;
  /** The `QueryClient` to hydrate. The default is the one from the nearest `QueryClientProvider`. */
  readonly queryClient?: QueryClient;
  /** The elements that read the hydrated queries. */
  readonly children?: ReactNode;
}

/** Bundlers reject `React.use` with React 18, because that version does not export it. */
const useExport = "use";

const useDecodedState = (
  registry: DecodingRegistry,
  state: DehydratedState | null | undefined
): DehydratedState | null | undefined => {
  if (!state) {
    return state;
  }

  const decoding = readSnapshotDecoding(registry, state);

  if (!(decoding instanceof Promise)) {
    return Result.getOrThrowWith(decoding, (failure) => failure);
  }

  if (!(useExport in React)) {
    decoding.catch(Function.constVoid);

    throw new Error(
      "HydrateQueries needs React 19 for codecs that decode asynchronously. Call hydrateQueries before you render instead."
    );
  }

  return React[useExport](decoding);
};

/**
 * Decodes a snapshot from `dehydrateQueries` and renders the native `<HydrationBoundary>` with it.
 * New queries are in the cache before the children render. Queries that the cache already holds
 * change after commit, and only if the snapshot is newer.
 *
 * Codecs that decode asynchronously suspend the component, which requires React 19. A decoding
 * failure leaves the cache unchanged and goes to the nearest error boundary.
 */
export const HydrateQueries = ({
  children,
  queryClient,
  registry,
  state,
}: HydrateQueriesProps): ReactElement => {
  const decoded = useDecodedState(registry, state);

  return (
    <HydrationBoundary
      options={decodedHydration}
      state={decoded}
      {...(queryClient && { queryClient })}
    >
      {children}
    </HydrationBoundary>
  );
};
