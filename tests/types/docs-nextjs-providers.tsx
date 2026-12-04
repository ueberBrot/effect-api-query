"use client";

import type { DehydratedState } from "@tanstack/react-query";
import {
  QueryClientProvider,
  isServer,
  useQueryClient,
} from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { hydrateQueries } from "@ueberbrot/effect-api-query";
import { use } from "react";
import type { ReactNode } from "react";

import { makeQueryClient, registry } from "./docs-nextjs-api.ts";

let browserQueryClient: QueryClient | undefined;

const getQueryClient = () => {
  if (isServer) {
    return makeQueryClient();
  }
  browserQueryClient ??= makeQueryClient();
  return browserQueryClient;
};

export function Providers({ children }: { readonly children: ReactNode }) {
  return (
    <QueryClientProvider client={getQueryClient()}>
      {children}
    </QueryClientProvider>
  );
}

const hydrations = new WeakMap<
  QueryClient,
  WeakMap<DehydratedState, Promise<void>>
>();

export function HydrateQueries({
  state,
  children,
}: {
  readonly state: DehydratedState;
  readonly children: ReactNode;
}) {
  const queryClient = useQueryClient();
  const started =
    hydrations.get(queryClient) ??
    new WeakMap<DehydratedState, Promise<void>>();
  hydrations.set(queryClient, started);
  let hydration = started.get(state);
  if (hydration === undefined) {
    hydration = hydrateQueries(queryClient, registry, state);
    started.set(state, hydration);
  }
  use(hydration);
  return children;
}
